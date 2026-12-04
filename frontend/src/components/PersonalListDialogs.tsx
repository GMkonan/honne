import type { FavoriteCandidate } from "../favoritesModel.ts";
import type { LibraryListsController } from "../useLibraryLists.ts";
import { PersonalListDeleteDialog } from "./PersonalListDeleteDialog.tsx";
import { PersonalListEditor } from "./PersonalListEditor.tsx";

interface PersonalListDialogsProps {
  controller: LibraryListsController;
  items: FavoriteCandidate[];
  libraryUnavailable: boolean;
}

export function PersonalListDialogs(
  { controller, items, libraryUnavailable }: PersonalListDialogsProps,
) {
  return (
    <>
      {controller.editor && (
        <PersonalListEditor
          list={controller.editor.list}
          initialFocus={controller.editor.initialFocus}
          items={items}
          libraryUnavailable={libraryUnavailable}
          onSave={controller.onSave}
          onClose={controller.closeEditor}
        />
      )}
      {controller.deleting && controller.selected && (
        <PersonalListDeleteDialog
          name={controller.selected.name}
          onDelete={controller.onDelete}
          onClose={controller.closeDelete}
        />
      )}
    </>
  );
}
