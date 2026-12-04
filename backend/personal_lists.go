package main

import (
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"unicode/utf8"
)

var (
	errInvalidPersonalList  = errors.New("invalid list")
	errPersonalListNotFound = errors.New("list not found")
)

type personalList struct {
	ID          int    `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	MediaIDs    []int  `json:"mediaIds"`
}

type personalListInput struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	MediaIDs    []int  `json:"mediaIds"`
}

func validatePersonalListText(input personalListInput) error {
	if strings.ContainsRune(input.Name, 0) || strings.ContainsRune(input.Description, 0) {
		return fmt.Errorf("%w: list text cannot contain null characters", errInvalidPersonalList)
	}
	if length := utf8.RuneCountInString(strings.TrimSpace(input.Name)); length < 1 || length > 120 {
		return fmt.Errorf("%w: name must contain between 1 and 120 characters", errInvalidPersonalList)
	}
	if utf8.RuneCountInString(strings.TrimSpace(input.Description)) > 2000 {
		return fmt.Errorf("%w: description cannot exceed 2000 characters", errInvalidPersonalList)
	}
	return nil
}

func clonePersonalLists(lists []personalList) []personalList {
	result := make([]personalList, len(lists))
	for index, list := range lists {
		list.MediaIDs = append([]int{}, list.MediaIDs...)
		result[index] = list
	}
	return result
}

func normalizeSnapshotPersonalLists(snapshot *persistedStore) error {
	if snapshot.Version < 13 && (snapshot.PersonalLists != nil || snapshot.NextListID != 0) {
		return errors.New("personal lists require backup version 13")
	}
	if snapshot.NextListID < 0 || snapshot.NextListID == math.MaxInt {
		return errors.New("invalid next list ID")
	}
	snapshot.NextListID = max(1, snapshot.NextListID)
	if snapshot.PersonalLists == nil {
		snapshot.PersonalLists = []personalList{}
	}
	seen := make(map[int]bool, len(snapshot.PersonalLists))
	for index := range snapshot.PersonalLists {
		list := &snapshot.PersonalLists[index]
		if list.ID <= 0 || list.ID >= math.MaxInt-1 || seen[list.ID] {
			return errors.New("invalid or duplicate list ID")
		}
		seen[list.ID] = true
		if err := validatePersonalListText(personalListInput{Name: list.Name, Description: list.Description}); err != nil {
			return err
		}
		if err := validateFavorites(list.MediaIDs, snapshot.Items); err != nil {
			return fmt.Errorf("%w: lists must contain unique titles from the current Library", errInvalidPersonalList)
		}
		list.Name = strings.TrimSpace(list.Name)
		list.Description = strings.TrimSpace(list.Description)
		if list.MediaIDs == nil {
			list.MediaIDs = []int{}
		}
		snapshot.NextListID = max(snapshot.NextListID, list.ID+1)
	}
	return nil
}

func (s *store) listPersonalLists() []personalList {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return clonePersonalLists(s.personalLists)
}

func (s *store) savePersonalList(id int, input personalListInput) (personalList, error) {
	if err := validatePersonalListText(input); err != nil {
		return personalList{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	index := slices.IndexFunc(s.personalLists, func(list personalList) bool { return list.ID == id })
	if id != 0 && index < 0 {
		return personalList{}, errPersonalListNotFound
	}
	if err := validateFavorites(input.MediaIDs, s.items); err != nil {
		return personalList{}, fmt.Errorf("%w: choose unique titles from the current Library", errInvalidPersonalList)
	}
	if id == 0 && s.nextListID >= math.MaxInt-1 {
		return personalList{}, fmt.Errorf("%w: list IDs are exhausted", errInvalidPersonalList)
	}
	original, originalNextID := clonePersonalLists(s.personalLists), s.nextListID
	list := personalList{ID: id, Name: strings.TrimSpace(input.Name), Description: strings.TrimSpace(input.Description), MediaIDs: append([]int{}, input.MediaIDs...)}
	if id == 0 {
		list.ID = s.nextListID
		s.nextListID++
		s.personalLists = append(s.personalLists, list)
	} else {
		s.personalLists[index] = list
	}
	if err := s.persistLocked(); err != nil {
		s.personalLists, s.nextListID = original, originalNextID
		return personalList{}, fmt.Errorf("persist personal list: %w", err)
	}
	list.MediaIDs = slices.Clone(list.MediaIDs)
	return list, nil
}

func (s *store) deletePersonalList(id int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	index := slices.IndexFunc(s.personalLists, func(list personalList) bool { return list.ID == id })
	if index < 0 {
		return errPersonalListNotFound
	}
	original := clonePersonalLists(s.personalLists)
	s.personalLists = slices.Delete(s.personalLists, index, index+1)
	if err := s.persistLocked(); err != nil {
		s.personalLists = original
		return fmt.Errorf("persist list deletion: %w", err)
	}
	return nil
}

func (s *store) removePersonalListMembershipsLocked(mediaID int) {
	for index := range s.personalLists {
		s.personalLists[index].MediaIDs = slices.DeleteFunc(s.personalLists[index].MediaIDs, func(id int) bool { return id == mediaID })
	}
}
