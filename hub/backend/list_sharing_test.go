package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func createListOwner(t *testing.T, f *hubFixture, pub, recovery int) listOwner {
	t.Helper()
	return decodeResponse[listOwner](t, f.request("POST", "/api/list-publisher/register", "", listPublisherCreate{f.invite(), credential(pub), credential(recovery)}, 201))
}

func listSnapshot(generation, revision int64, read int) sharedListSnapshot {
	return sharedListSnapshot{SchemaVersion: 1, Generation: generation, Revision: revision, Active: true, ReadToken: credential(read), Name: "Weekend", Description: "Only these titles", Entries: []snapshotEntry{{Key: "z-last", Title: "First", Type: "movie"}, {Key: "a-first", Title: "Second", Type: "book"}}}
}

func TestSharedListRejectsMalformedQueriesAndImageMIME(t *testing.T) {
	f := fixture(t)
	o := createListOwner(t, f, 3101, 3102)
	slug := credential(3103)
	f.request("PUT", "/api/list-publisher/lists/"+slug, credential(3101), listSnapshot(o.Generation, 1, 3104), 200)
	f.request("GET", "/api/public/lists/"+slug+"?q=%ZZ", credential(3104), nil, 400)
	r := httptest.NewRequest("POST", "/api/list-publisher/assets", bytes.NewReader(pngFixture(t, 2, 2)))
	r.Header.Set("Authorization", "Bearer "+credential(3101))
	r.Header.Set("Content-Type", "text/html")
	w := httptest.NewRecorder()
	f.api.ServeHTTP(w, r)
	if w.Code != 415 {
		t.Fatal("list assets accepted a nonimage content type")
	}
}

func TestListSharingIndependentReadOnlyOrderedAndDurable(t *testing.T) {
	f := fixture(t)
	o := createListOwner(t, f, 1001, 1002)
	slug := credential(1003)
	input := listSnapshot(o.Generation, 1, 1004)
	asset := decodeResponse[map[string]string](t, f.request("POST", "/api/list-publisher/assets", credential(1001), pngFixture(t, 3, 3), 200))["assetId"]
	input.Entries[0].CoverAssetID = asset
	f.request("PUT", "/api/list-publisher/lists/"+slug, credential(1001), input, 200)
	f.request("PUT", "/api/list-publisher/lists/"+slug, credential(1001), input, 200)
	f.reopen()
	page := decodeResponse[sharedListPage](t, f.request("GET", "/api/public/lists/"+slug, credential(1004), nil, 200))
	if page.Name != "Weekend" || len(page.Entries) != 2 || page.Entries[0].Title != "First" || page.Entries[1].Title != "Second" {
		t.Fatalf("curated order lost: %#v", page)
	}
	f.request("GET", page.Entries[0].CoverURL, credential(1004), nil, 200)
	f.request("GET", page.Entries[0].CoverURL, "", nil, 404)
	f.request("GET", "/api/public/lists/"+slug, "", nil, 404)
	f.request("GET", "/api/public/lists/"+slug, credential(1001), nil, 404)
	f.request("POST", "/api/public/lists/"+slug, credential(1004), map[string]string{}, 405)
	var profiles int
	if err := f.store.db.QueryRow("SELECT COUNT(*) FROM profiles").Scan(&profiles); err != nil || profiles != 0 {
		t.Fatalf("profile was created: %d %v", profiles, err)
	}
	directory := decodeResponse[profileList](t, f.request("GET", "/api/public/profiles", "", nil, 200))
	if directory.Total != 0 {
		t.Fatal("list leaked into directory")
	}
	filtered := decodeResponse[sharedListPage](t, f.request("GET", "/api/public/lists/"+slug+"?q=second&pageSize=1", credential(1004), nil, 200))
	if filtered.Total != 1 || filtered.EntryCount != 2 || filtered.Entries[0].Title != "Second" {
		t.Fatal("search/count contract")
	}
}

func TestListSharingRotationRevocationStaleWorkAndAssets(t *testing.T) {
	f := fixture(t)
	o := createListOwner(t, f, 1101, 1102)
	slug := credential(1103)
	input := listSnapshot(o.Generation, 1, 1104)
	asset := decodeResponse[map[string]string](t, f.request("POST", "/api/list-publisher/assets", credential(1101), pngFixture(t, 2, 2), 200))["assetId"]
	input.Entries[0].CoverAssetID = asset
	f.request("PUT", "/api/list-publisher/lists/"+slug, credential(1101), input, 200)
	old := input
	input.Revision = 2
	input.ReadToken = credential(1105)
	f.request("PUT", "/api/list-publisher/lists/"+slug, credential(1101), input, 200)
	f.request("GET", "/api/public/lists/"+slug, credential(1104), nil, 404)
	f.request("GET", "/api/public/lists/"+slug+"/assets/"+asset, credential(1104), nil, 404)
	f.request("GET", "/api/public/lists/"+slug, credential(1105), nil, 200)
	f.request("PUT", "/api/list-publisher/lists/"+slug, credential(1101), old, 409)
	revoked := sharedListSnapshot{SchemaVersion: 1, Generation: o.Generation, Revision: 3, ReadToken: credential(1105), Entries: []snapshotEntry{}}
	f.request("PUT", "/api/list-publisher/lists/"+slug, credential(1101), revoked, 200)
	f.reopen()
	f.request("GET", "/api/public/lists/"+slug, credential(1105), nil, 404)
	f.request("GET", "/api/public/lists/"+slug+"/assets/"+asset, credential(1105), nil, 404)
	f.request("PUT", "/api/list-publisher/lists/"+slug, credential(1101), input, 409)
	o2 := createListOwner(t, f, 1111, 1112)
	input.Generation = o2.Generation
	input.Revision = 99
	f.request("PUT", "/api/list-publisher/lists/"+slug, credential(1111), input, 404)
}

func TestListPublisherInvitationIsolationRecoveryAndLostAcknowledgements(t *testing.T) {
	f := fixture(t)
	invite := f.invite()
	req := listPublisherCreate{invite, credential(1201), credential(1202)}
	o := decodeResponse[listOwner](t, f.request("POST", "/api/list-publisher/register", "", req, 201))
	f.reopen()
	f.request("POST", "/api/list-publisher/register", "", req, 200)
	f.request("POST", "/api/publisher/profiles", "", createRequest{invite, "cannot-reuse", credential(1211), credential(1212)}, 400)
	profileInvite := f.invite()
	f.request("POST", "/api/publisher/profiles", "", createRequest{profileInvite, "normal-profile", credential(1221), credential(1222)}, 201)
	f.request("POST", "/api/list-publisher/register", "", listPublisherCreate{profileInvite, credential(1231), credential(1232)}, 400)
	slug := credential(1240)
	input := listSnapshot(o.Generation, 1, 1241)
	f.request("PUT", "/api/list-publisher/lists/"+slug, credential(1201), input, 200)
	recovery := listPublisherRecovery{o.PublisherID, credential(1202), credential(1251), credential(1252)}
	f.request("POST", "/api/list-publisher/recover", "", recovery, 200)
	f.reopen()
	f.request("POST", "/api/list-publisher/recover", "", recovery, 200)
	f.request("GET", "/api/list-publisher/status", credential(1201), nil, 401)
	f.request("GET", "/api/public/lists/"+slug, credential(1241), nil, 404)
	f.request("PUT", "/api/list-publisher/lists/"+slug, credential(1201), input, 401)
	recovery.PublisherToken = credential(1261)
	recovery.NewRecoveryToken = credential(1262)
	f.request("POST", "/api/list-publisher/recover", "", recovery, 401)
}

func TestSharedListFieldConsentAndSecretStorage(t *testing.T) {
	f := fixture(t)
	o := createListOwner(t, f, 1301, 1302)
	input := listSnapshot(o.Generation, 1, 1303)
	slug := credential(1304)
	rating := 8
	input.Entries[0].Status = "completed"
	input.Entries[0].Rating = &rating
	f.request("PUT", "/api/list-publisher/lists/"+slug, credential(1301), input, 400)
	input.ShareStatus = true
	input.ShareRating = true
	f.request("PUT", "/api/list-publisher/lists/"+slug, credential(1301), input, 200)
	w := f.request("GET", "/api/public/lists/"+slug, credential(1303), nil, 200)
	if strings.Contains(w.Body.String(), credential(1303)) || strings.Contains(w.Body.String(), "generation") {
		t.Fatal("secret or internal state leaked")
	}
	var payload, readHash string
	if err := f.store.db.QueryRow("SELECT payload,read_hash FROM shared_lists WHERE slug=?", slug).Scan(&payload, &readHash); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(payload, credential(1303)) || readHash == credential(1303) {
		t.Fatal("plaintext read key stored")
	}
	input.Entries[0].Status = ""
	input.ShareStatus = false
	input.Revision = 2
	encoded, _ := json.Marshal(input)
	var obj map[string]any
	_ = json.Unmarshal(encoded, &obj)
	obj["notes"] = "private"
	f.request("PUT", "/api/list-publisher/lists/"+slug, credential(1301), obj, 400)
	if _, err := f.store.listPublisherStatus(context.Background(), readHash); err == nil {
		t.Fatal("viewer authorized as publisher")
	}
}
