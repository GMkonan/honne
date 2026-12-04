package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
)

func (a *app) getPersonalLists(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, a.store.listPersonalLists())
}

func personalListID(w http.ResponseWriter, r *http.Request) (int, bool) {
	id, err := strconv.Atoi(r.PathValue("id"))
	if err != nil || id < 1 {
		writeError(w, http.StatusBadRequest, "invalid list ID")
		return 0, false
	}
	return id, true
}

func (a *app) getPersonalList(w http.ResponseWriter, r *http.Request) {
	id, ok := personalListID(w, r)
	if !ok {
		return
	}
	for _, list := range a.store.listPersonalLists() {
		if list.ID == id {
			writeJSON(w, http.StatusOK, list)
			return
		}
	}
	writeError(w, http.StatusNotFound, "list not found")
}

func (a *app) savePersonalList(w http.ResponseWriter, r *http.Request) {
	id := 0
	if r.Method == http.MethodPut {
		var ok bool
		id, ok = personalListID(w, r)
		if !ok {
			return
		}
	}
	if strings.TrimSpace(strings.Split(r.Header.Get("Content-Type"), ";")[0]) != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, "list must be sent as application/json")
		return
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	decoder.DisallowUnknownFields()
	var input personalListInput
	var extra any
	if err := decoder.Decode(&input); err != nil {
		writeError(w, http.StatusBadRequest, "invalid list request body")
		return
	}
	if err := decoder.Decode(&extra); err != io.EOF {
		writeError(w, http.StatusBadRequest, "invalid list request body")
		return
	}
	list, err := a.store.savePersonalList(id, input)
	if err != nil {
		writePersonalListError(w, err)
		return
	}
	status := http.StatusOK
	if id == 0 {
		status = http.StatusCreated
	}
	writeJSON(w, status, list)
}

func (a *app) deletePersonalList(w http.ResponseWriter, r *http.Request) {
	id, ok := personalListID(w, r)
	if !ok {
		return
	}
	if err := a.store.deletePersonalList(id); err != nil {
		writePersonalListError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func writePersonalListError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errPersonalListNotFound):
		writeError(w, http.StatusNotFound, "list not found")
	case errors.Is(err, errInvalidPersonalList):
		writeError(w, http.StatusUnprocessableEntity, err.Error())
	default:
		writeError(w, http.StatusInternalServerError, "could not save list changes")
	}
}
