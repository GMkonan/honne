import { useEffect, useRef, useState } from "react";
import {
  canonicalizePersonalListRoute,
  navigatePersonalList,
  navigatePersonalLists,
  personalListIDFromHash,
} from "./appNavigation.ts";
import {
  type PersonalList,
  personalListError,
  type PersonalListInput,
} from "./personalListsModel.ts";
import {
  deletePersonalList,
  loadPersonalLists,
  savePersonalList,
} from "./services/personalLists.ts";

export function useLibraryLists(
  { active, librarySize }: { active: boolean; librarySize: number },
) {
  const [lists, setLists] = useState<PersonalList[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [generation, setGeneration] = useState(0);
  const [listID, setListID] = useState(personalListIDFromHash);
  const [editor, setEditor] = useState<
    { list: PersonalList | null; initialFocus: "name" | "titles" } | null
  >(null);
  const [deleting, setDeleting] = useState(false);
  const [notice, setNotice] = useState("");
  const activeRef = useRef(active);
  activeRef.current = active;

  useEffect(() => {
    function handleRoute() {
      canonicalizePersonalListRoute();
      setListID(personalListIDFromHash());
      setEditor(null);
      setDeleting(false);
    }
    handleRoute();
    globalThis.addEventListener("hashchange", handleRoute);
    return () => globalThis.removeEventListener("hashchange", handleRoute);
  }, []);

  const previousListID = useRef(listID);
  useEffect(() => {
    if (active && previousListID.current !== listID) {
      document.querySelector<HTMLElement>("main")?.focus({
        preventScroll: true,
      });
    }
    previousListID.current = listID;
  }, [active, listID]);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void loadPersonalLists(controller.signal).then((next) => {
      if (!controller.signal.aborted) setLists(next);
    }).catch((caught: unknown) => {
      if (!controller.signal.aborted) setError(personalListError(caught));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [active, generation, librarySize]);

  const selected = lists.find((list) => list.id === listID);

  function openEditor(
    list: PersonalList | null,
    initialFocus: "name" | "titles" = "name",
  ) {
    setNotice("");
    setEditor({ list, initialFocus });
  }

  async function handleSave(input: PersonalListInput, signal: AbortSignal) {
    const route = globalThis.location.hash;
    const saved = await savePersonalList(
      editor?.list?.id ?? null,
      input,
      signal,
    );
    if (
      signal.aborted || !activeRef.current || route !== globalThis.location.hash
    ) return;
    setLists((current) =>
      current.some((list) => list.id === saved.id)
        ? current.map((list) => list.id === saved.id ? saved : list)
        : [...current, saved]
    );
    setEditor(null);
    setNotice("List saved.");
    navigatePersonalList(saved.id);
  }

  async function handleDelete(signal: AbortSignal) {
    if (!selected) return;
    const route = globalThis.location.hash;
    await deletePersonalList(selected.id, signal);
    if (
      signal.aborted || !activeRef.current || route !== globalThis.location.hash
    ) return;
    setLists((current) => current.filter((list) => list.id !== selected.id));
    setDeleting(false);
    setNotice("List deleted. Your Library titles are unchanged.");
    navigatePersonalLists();
  }

  return {
    lists,
    loading,
    error,
    listID,
    selected,
    editor,
    deleting,
    notice,
    blocked: listID !== null && !selected,
    refresh: () => setGeneration((current) => current + 1),
    openEditor,
    closeEditor: () => setEditor(null),
    openDelete: () => {
      setNotice("");
      setDeleting(true);
    },
    closeDelete: () => setDeleting(false),
    onSave: handleSave,
    onDelete: handleDelete,
  };
}

export type LibraryListsController = ReturnType<typeof useLibraryLists>;
