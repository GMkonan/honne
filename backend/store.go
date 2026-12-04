package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sync"
)

const persistedStoreVersion = 14

type libraryAppearance struct {
	BannerContentType string `json:"bannerContentType,omitempty"`
	BannerData        []byte `json:"bannerData,omitempty"`
	AvatarContentType string `json:"avatarContentType,omitempty"`
	AvatarData        []byte `json:"avatarData,omitempty"`
}

var errStoreClosed = errors.New("store is closed")

type persistedStore struct {
	Version          int               `json:"version"`
	Items            []Media           `json:"items"`
	SyncJobs         []syncJob         `json:"syncJobs,omitempty"`
	Activities       []Activity        `json:"activities,omitempty"`
	FavoriteMediaIDs []int             `json:"favoriteMediaIds,omitempty"`
	TopNineMediaIDs  []int             `json:"topNineMediaIds,omitempty"`
	Appearance       libraryAppearance `json:"appearance,omitempty"`
	Preferences      *appPreferences   `json:"preferences,omitempty"`
	NextID           int               `json:"nextId,omitempty"`
	NextJobID        int64             `json:"nextJobId,omitempty"`
	NextActivityID   int64             `json:"nextActivityId,omitempty"`
	Community        *communityState   `json:"community,omitempty"`
	PersonalLists    []personalList    `json:"personalLists,omitempty"`
	NextListID       int               `json:"nextListId,omitempty"`
	ListSharing      *listSharingState `json:"listSharing,omitempty"`
}

type store struct {
	mu                sync.RWMutex
	publicationMu     sync.Mutex
	path              string
	db                *sql.DB
	sqlite            bool
	closed            bool
	items             []Media
	syncJobs          []syncJob
	activities        []Activity
	favoriteMediaIDs  []int
	topNineMediaIDs   []int
	appearance        libraryAppearance
	preferences       appPreferences
	nextID            int
	nextJobID         int64
	nextActivityID    int64
	community         *communityState
	communityCancel   func()
	personalLists     []personalList
	nextListID        int
	listSharing       *listSharingState
	listSharingCancel func()
}

func newStore(path string) (*store, error) {
	s := emptyStore(path)
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 {
		return s, nil
	}
	if trimmed[0] == '[' {
		if err := json.Unmarshal(trimmed, &s.items); err != nil {
			return nil, fmt.Errorf("decode legacy data file: %w", err)
		}
	} else {
		var persisted persistedStore
		if err := json.Unmarshal(trimmed, &persisted); err != nil {
			return nil, fmt.Errorf("decode data file: %w", err)
		}
		if persisted.Version < 1 || persisted.Version > persistedStoreVersion {
			return nil, fmt.Errorf("unsupported data file version %d", persisted.Version)
		}
		if err := normalizeSnapshotPreferences(&persisted); err != nil {
			return nil, err
		}
		if err := normalizeSnapshotPersonalLists(&persisted); err != nil {
			return nil, err
		}
		if err := validateCommunityState(persisted.Community, persisted.Items); err != nil {
			return nil, err
		}
		if err := validateListSharing(persisted); err != nil {
			return nil, err
		}
		s.loadSnapshot(persisted)
	}
	s.normalizeLoadedState()
	return s, nil
}

func emptyStore(path string) *store {
	return &store{
		path: path, items: []Media{}, syncJobs: []syncJob{}, activities: []Activity{}, favoriteMediaIDs: []int{}, topNineMediaIDs: []int{},
		preferences: defaultPreferences(), personalLists: []personalList{}, nextListID: 1,
		nextID: 1, nextJobID: 1, nextActivityID: 1,
	}
}

func (s *store) loadSnapshot(snapshot persistedStore) {
	s.items = snapshot.Items
	s.syncJobs = snapshot.SyncJobs
	if snapshot.Activities != nil {
		s.activities = snapshot.Activities
	}
	if snapshot.FavoriteMediaIDs != nil {
		s.favoriteMediaIDs = snapshot.FavoriteMediaIDs
	}
	if snapshot.Version < 10 {
		s.topNineMediaIDs = slices.Clone(s.favoriteMediaIDs)
	} else if snapshot.TopNineMediaIDs != nil {
		s.topNineMediaIDs = snapshot.TopNineMediaIDs
	}
	s.appearance = snapshot.Appearance
	s.community = cloneCommunity(snapshot.Community)
	s.listSharing = cloneListSharing(snapshot.ListSharing)
	s.personalLists = clonePersonalLists(snapshot.PersonalLists)
	s.nextListID = max(1, snapshot.NextListID)
	s.preferences = preferencesFromSnapshot(snapshot)
	if snapshot.NextID > s.nextID {
		s.nextID = snapshot.NextID
	}
	if snapshot.NextJobID > s.nextJobID {
		s.nextJobID = snapshot.NextJobID
	}
	if snapshot.NextActivityID > s.nextActivityID {
		s.nextActivityID = snapshot.NextActivityID
	}
}

func (s *store) normalizeLoadedState() {
	if s.items == nil {
		s.items = []Media{}
	}
	if s.syncJobs == nil {
		s.syncJobs = []syncJob{}
	}
	if s.activities == nil {
		s.activities = []Activity{}
	}
	if s.favoriteMediaIDs == nil {
		s.favoriteMediaIDs = []int{}
	}
	if s.topNineMediaIDs == nil {
		s.topNineMediaIDs = []int{}
	}
	for index := range s.items {
		if s.items[index].PlayedOnPlatforms == nil {
			s.items[index].PlayedOnPlatforms = []string{}
		}
		if s.items[index].CatalogPlatforms == nil {
			s.items[index].CatalogPlatforms = []string{}
		}
		item := s.items[index]
		if item.ID >= s.nextID {
			s.nextID = item.ID + 1
		}
	}
	for _, job := range s.syncJobs {
		if job.ID >= s.nextJobID {
			s.nextJobID = job.ID + 1
		}
		if job.MediaID >= s.nextID {
			s.nextID = job.MediaID + 1
		}
	}
	for _, activity := range s.activities {
		if activity.ID >= s.nextActivityID {
			s.nextActivityID = activity.ID + 1
		}
		if activity.MediaID >= s.nextID {
			s.nextID = activity.MediaID + 1
		}
	}
	if overflow := len(s.activities) - maxStoredActivities; overflow > 0 {
		s.activities = slices.Delete(s.activities, 0, overflow)
	}
}

func (s *store) snapshotLocked() persistedStore {
	preferences := s.preferences
	if preferences.StartPage == "" {
		preferences = defaultPreferences()
	}
	return persistedStore{
		Version: persistedStoreVersion, Items: s.items, SyncJobs: s.syncJobs, Activities: s.activities,
		FavoriteMediaIDs: s.favoriteMediaIDs, TopNineMediaIDs: s.topNineMediaIDs, Appearance: s.appearance,
		Community:     s.community,
		ListSharing:   s.listSharing,
		PersonalLists: s.personalLists, NextListID: s.nextListID,
		Preferences: &preferences,
		NextID:      s.nextID, NextJobID: s.nextJobID, NextActivityID: s.nextActivityID,
	}
}

func (s *store) cloneSnapshotLocked() persistedStore {
	snapshot := s.snapshotLocked()
	snapshot.Items = slices.Clone(snapshot.Items)
	snapshot.SyncJobs = slices.Clone(snapshot.SyncJobs)
	snapshot.Activities = slices.Clone(snapshot.Activities)
	snapshot.FavoriteMediaIDs = slices.Clone(snapshot.FavoriteMediaIDs)
	snapshot.TopNineMediaIDs = slices.Clone(snapshot.TopNineMediaIDs)
	snapshot.Appearance.BannerData = slices.Clone(snapshot.Appearance.BannerData)
	snapshot.Appearance.AvatarData = slices.Clone(snapshot.Appearance.AvatarData)
	snapshot.Community = cloneCommunity(snapshot.Community)
	snapshot.ListSharing = cloneListSharing(snapshot.ListSharing)
	snapshot.PersonalLists = clonePersonalLists(snapshot.PersonalLists)
	return snapshot
}

func (s *store) restoreSnapshotLocked(snapshot persistedStore) {
	s.items = snapshot.Items
	s.syncJobs = snapshot.SyncJobs
	s.activities = snapshot.Activities
	s.favoriteMediaIDs = snapshot.FavoriteMediaIDs
	s.topNineMediaIDs = snapshot.TopNineMediaIDs
	s.appearance = snapshot.Appearance
	s.community = cloneCommunity(snapshot.Community)
	s.listSharing = cloneListSharing(snapshot.ListSharing)
	s.preferences = preferencesFromSnapshot(snapshot)
	s.personalLists = clonePersonalLists(snapshot.PersonalLists)
	s.nextListID = max(1, snapshot.NextListID)
	s.nextID = snapshot.NextID
	s.nextJobID = snapshot.NextJobID
	s.nextActivityID = snapshot.NextActivityID
}

func (s *store) marshalSnapshotLocked() ([]byte, error) {
	return json.MarshalIndent(s.snapshotLocked(), "", "  ")
}

func (s *store) persistLocked() (err error) {
	if s.closed {
		return errStoreClosed
	}
	previousCommunity := cloneCommunity(s.community)
	previousListSharing := cloneListSharing(s.listSharing)
	s.reconcileCommunityLocked()
	s.reconcileListSharingLocked()
	defer func() {
		if err != nil {
			s.community = previousCommunity
			s.listSharing = previousListSharing
		}
	}()
	if s.sqlite {
		if s.db == nil {
			return errStoreClosed
		}
		return replaceSQLiteSnapshot(s.db, s.snapshotLocked())
	}
	return s.persistJSONLocked()
}

func (s *store) persistJSONLocked() (err error) {
	if err := os.MkdirAll(filepath.Dir(s.path), 0o755); err != nil {
		return err
	}
	data, err := s.marshalSnapshotLocked()
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	file, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer func() {
		if file != nil {
			_ = file.Close()
		}
		if err != nil {
			_ = os.Remove(tmp)
		}
	}()
	if err = file.Chmod(0o600); err != nil {
		return err
	}
	if _, err = file.Write(data); err != nil {
		return err
	}
	if err = file.Sync(); err != nil {
		return err
	}
	if err = file.Close(); err != nil {
		file = nil
		return err
	}
	file = nil
	if err = os.Rename(tmp, s.path); err != nil {
		return err
	}
	if err = syncFileParent(s.path); err != nil {
		return err
	}
	return nil
}

func syncFileParent(path string) error {
	directory, err := os.Open(filepath.Dir(path))
	if err != nil {
		return fmt.Errorf("open parent directory: %w", err)
	}
	defer directory.Close()
	if err := directory.Sync(); err != nil {
		return fmt.Errorf("sync parent directory: %w", err)
	}
	return nil
}

func (s *store) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil
	}
	s.closed = true
	if s.db == nil {
		return nil
	}
	err := s.db.Close()
	s.db = nil
	return err
}

func writeAndSyncFile(path string, data []byte, mode os.FileMode) (err error) {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, mode)
	if err != nil {
		return err
	}
	defer func() {
		if file != nil {
			_ = file.Close()
		}
	}()
	if err = file.Chmod(mode); err != nil {
		return err
	}
	if _, err = file.Write(data); err != nil {
		return err
	}
	if err = file.Sync(); err != nil {
		return err
	}
	if err = file.Close(); err != nil {
		file = nil
		return err
	}
	file = nil
	return nil
}
