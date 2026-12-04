package main

import (
	"context"
	"errors"
	"sync"
	"testing"
)

func TestRecoveryConsumesKeyAndCannotReplayAcrossBindings(t *testing.T) {
	f := fixture(t)
	f.create("one-use-reader", 1, 2)
	accepted := recoverRequest{"one-use-reader", credential(2), credential(3), credential(20)}
	first, err := f.store.recover(context.Background(), accepted)
	if err != nil {
		t.Fatal(err)
	}
	f.reopen()
	retry, err := f.store.recover(context.Background(), accepted)
	if err != nil || retry != first {
		t.Fatalf("lost recovery response was not replayable: %+v %v", retry, err)
	}
	// This request was prepared under the old key but has never reached the hub before.
	neverAccepted := recoverRequest{"one-use-reader", credential(2), credential(4), credential(21)}
	if _, err := f.store.recover(context.Background(), neverAccepted); err == nil {
		t.Fatal("consumed recovery key authorized a delayed request")
	}
	secondRequest := recoverRequest{"one-use-reader", credential(20), credential(5), credential(22)}
	second, err := f.store.recover(context.Background(), secondRequest)
	if err != nil || second.Generation != first.Generation+1 {
		t.Fatalf("new recovery key failed: %+v %v", second, err)
	}
	if _, err := f.store.recover(context.Background(), accepted); err == nil {
		t.Fatal("retired recovery receipt regained ownership")
	}
	hash, _ := verifier(credential(5))
	if _, err := f.store.remove(context.Background(), hash); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.recover(context.Background(), secondRequest); err == nil {
		t.Fatal("old recovery receipt resurrected owner-deleted profile")
	}
	if _, err := f.store.recover(context.Background(), recoverRequest{"one-use-reader", credential(22), credential(6), credential(2)}); err == nil {
		t.Fatal("retired recovery key was reusable as a new key")
	}
	current := recoverRequest{"one-use-reader", credential(22), credential(6), credential(23)}
	if _, err := f.store.recover(context.Background(), current); err != nil {
		t.Fatal(err)
	}
	if err := f.store.moderate(context.Background(), "one-use-reader", "remove"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.recover(context.Background(), current); err == nil {
		t.Fatal("recovery receipt bypassed moderation")
	}
}

func TestRacingRecoveryRequestsConsumeExactlyOnce(t *testing.T) {
	f := fixture(t)
	f.create("single-winner", 1, 2)
	start := make(chan struct{})
	var wg sync.WaitGroup
	var results [2]binding
	var failures [2]error
	requests := [2]recoverRequest{
		{"single-winner", credential(2), credential(3), credential(20)},
		{"single-winner", credential(2), credential(4), credential(21)},
	}
	for i := range requests {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			<-start
			results[index], failures[index] = f.store.recover(context.Background(), requests[index])
		}(i)
	}
	close(start)
	wg.Wait()
	winner := -1
	for i, err := range failures {
		if err == nil {
			if winner != -1 {
				t.Fatal("two requests consumed the same recovery key")
			}
			winner = i
			continue
		}
		var denied *apiError
		if !errors.As(err, &denied) || denied.Status != 401 {
			t.Fatal(err)
		}
	}
	if winner == -1 || results[winner].Generation != 2 {
		t.Fatal("recovery did not have exactly one winner")
	}
	f.reopen()
	if replay, err := f.store.recover(context.Background(), requests[winner]); err != nil || replay != results[winner] {
		t.Fatal("winning recovery receipt did not persist")
	}
}

func TestRacingDeletionAndPublicationCannotResurrect(t *testing.T) {
	f := fixture(t)
	f.create("delete-race", 1, 2)
	hash, _ := verifier(credential(1))
	start := make(chan struct{})
	var wg sync.WaitGroup
	var deletionError error
	wg.Add(2)
	go func() {
		defer wg.Done()
		<-start
		_, _ = f.store.publish(context.Background(), hash, baseSnapshot(1, 99))
	}()
	go func() { defer wg.Done(); <-start; _, deletionError = f.store.remove(context.Background(), hash) }()
	close(start)
	wg.Wait()
	if deletionError != nil {
		t.Fatal(deletionError)
	}
	if _, err := f.store.profile(context.Background(), "delete-race"); err == nil {
		t.Fatal("racing snapshot resurrected deleted profile")
	}
	if _, err := f.store.publish(context.Background(), hash, baseSnapshot(1, 100)); err == nil {
		t.Fatal("old publisher resurrected deleted profile")
	}
}

func TestRacingModerationPurgesSnapshotAndStagedAssets(t *testing.T) {
	f := fixture(t)
	f.create("moderation-race", 1, 2)
	hash, _ := verifier(credential(1))
	image, err := normalizeImage(pngFixture(t, 2, 2))
	if err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	var wg sync.WaitGroup
	var publicationError, assetError, moderationError error
	wg.Add(3)
	go func() {
		defer wg.Done()
		<-start
		_, publicationError = f.store.publish(context.Background(), hash, baseSnapshot(1, 99))
	}()
	go func() { defer wg.Done(); <-start; _, assetError = f.store.saveAsset(context.Background(), hash, image) }()
	go func() {
		defer wg.Done()
		<-start
		moderationError = f.store.moderate(context.Background(), "moderation-race", "suspend")
	}()
	close(start)
	wg.Wait()
	if moderationError != nil {
		t.Fatal(moderationError)
	}
	for _, err := range []error{publicationError, assetError} {
		if err == nil {
			continue
		}
		var blocked *apiError
		if !errors.As(err, &blocked) || blocked.Status != 403 {
			t.Fatal(err)
		}
	}
	f.reopen()
	if _, err := f.store.profile(context.Background(), "moderation-race"); err == nil {
		t.Fatal("snapshot survived racing moderation")
	}
	var entries, assets int
	if err := f.store.db.QueryRow("SELECT COUNT(*) FROM entries").Scan(&entries); err != nil {
		t.Fatal(err)
	}
	if err := f.store.db.QueryRow("SELECT COUNT(*) FROM assets").Scan(&assets); err != nil {
		t.Fatal(err)
	}
	if entries != 0 || assets != 0 {
		t.Fatal("racing writes escaped moderation purge")
	}
}
