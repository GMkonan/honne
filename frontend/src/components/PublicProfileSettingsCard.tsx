import {
  type ChangeEvent,
  type FormEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { ExternalLink, Globe2 } from "lucide-react";
import type {
  PublicProfileConfiguration,
  PublicProfileLibraryItem,
  PublicProfilePreview as Preview,
  PublicProfileState,
  PublicProfileStatus,
} from "../publicProfileModel.ts";
import {
  activatePublicProfile,
  deletePublicAvatar,
  downloadPublicRecoveryKey,
  loadPublicProfile,
  previewPublicProfile,
  PublicProfileError,
  recoverPublicProfile,
  removePublicProfile,
  retryPublicProfile,
  updatePublicProfile,
  uploadPublicAvatar,
} from "../services/publicProfile.ts";
import {
  privatePublicAvatar,
  PublicProfileImage,
  publicProfileLink,
  PublicProfilePreview,
} from "./PublicProfilePreview.tsx";
import "./PublicProfileSettingsCard.css";

const stateLabels: Record<PublicProfileState, string> = {
  disabled: "Sharing off",
  pending: "Publication queued",
  publishing: "Publishing",
  published: "Published",
  failed: "Needs attention",
  removing: "Removal pending",
  removed: "Removed",
  paused: "Publication paused",
  blocked: "Publication blocked",
};

const stateDescriptions: Record<PublicProfileState, string> = {
  disabled:
    "Nothing is shared until you review a preview and explicitly activate your profile.",
  pending:
    "Your request is saved locally and waiting to be sent. This is not confirmation that the public site has changed.",
  publishing:
    "Honne is sending your approved public data. Wait for confirmed publication below.",
  published:
    "The hub confirmed the last publication. Approved Library changes are sent automatically.",
  failed:
    "The latest request is not confirmed. The last accepted public version may still be visible. Review the error and retry.",
  removing:
    "Removal is saved and will be retried. The public profile may remain visible until the hub confirms removal.",
  removed:
    "The hub confirmed removal. Your private Library is unchanged. Publishing again requires explicit recovery and a new preview.",
  paused:
    "Updates are paused, including after a restore. Review a fresh preview and recover ownership before publishing again. The previous public version may still be visible.",
  blocked:
    "The hub has blocked publication. Contact its operator, then review and recover explicitly after admission is restored. Recovery cannot bypass a suspension.",
};

function messageFrom(caught: unknown): string {
  return caught instanceof Error
    ? caught.message
    : "Could not complete the public profile request. Try again.";
}

function publishedTime(raw: string): string {
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? raw : date.toLocaleString();
}

interface PublicProfileSettingsCardProps {
  media: readonly PublicProfileLibraryItem[];
}

export function PublicProfileSettingsCard(
  { media }: PublicProfileSettingsCardProps,
) {
  const [status, setStatus] = useState<PublicProfileStatus | null>(null);
  const [draft, setDraft] = useState<PublicProfileConfiguration | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshGeneration, setRefreshGeneration] = useState(0);
  const [working, setWorking] = useState("");
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [query, setQuery] = useState("");
  const [selectionLimit, setSelectionLimit] = useState(40);
  const [recovering, setRecovering] = useState(false);
  const [consent, setConsent] = useState(false);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarVersion, setAvatarVersion] = useState(0);
  const operationController = useRef<AbortController | null>(null);
  const pollController = useRef<AbortController | null>(null);
  const reviewHeading = useRef<HTMLHeadingElement | null>(null);
  const recoveryInput = useRef<HTMLInputElement | null>(null);
  const inviteInput = useRef<HTMLInputElement | null>(null);
  const retryInviteInput = useRef<HTMLInputElement | null>(null);
  const avatarInput = useRef<HTMLInputElement | null>(null);
  const previousMedia = useRef(media);
  const savedProjection = useRef("");
  const previewGeneration = useRef(0);

  useEffect(() => {
    if (working) return;
    let disposed = false;
    let requesting = false;
    let timer: number | undefined;
    let controller: AbortController | null = null;
    let nextDelay = 5000;

    async function poll() {
      if (disposed || requesting || document.visibilityState !== "visible") {
        return;
      }
      requesting = true;
      controller = new AbortController();
      const current = controller;
      pollController.current = current;
      try {
        const next = await loadPublicProfile(current.signal);
        if (disposed || current.signal.aborted) return;
        const projection = JSON.stringify([next.configuration, next.avatarUrl]);
        if (savedProjection.current && savedProjection.current !== projection) {
          previewGeneration.current += 1;
          setPreview(null);
          setConsent(false);
        }
        savedProjection.current = projection;
        setStatus(next);
        setDraft((existing) => existing ?? next.configuration);
        setLoadError("");
        nextDelay = next.available
          ? ["pending", "publishing", "removing"].includes(next.state)
            ? 3000
            : 30000
          : 0;
      } catch (caught: unknown) {
        if (!disposed && !current.signal.aborted) {
          setLoadError(messageFrom(caught));
          nextDelay = 15000;
        }
      } finally {
        requesting = false;
        if (pollController.current === current) pollController.current = null;
        if (!disposed && !current.signal.aborted) setLoading(false);
        if (!disposed && document.visibilityState === "visible" && nextDelay) {
          timer = globalThis.setTimeout(
            () => void poll(),
            current.signal.aborted ? 0 : nextDelay,
          );
        }
      }
    }

    function handleVisibility() {
      clearTimeout(timer);
      if (document.visibilityState !== "visible") controller?.abort();
      else void poll();
    }

    document.addEventListener("visibilitychange", handleVisibility);
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [refreshGeneration, working]);

  useEffect(() => () => operationController.current?.abort(), []);

  useEffect(() => {
    if (previousMedia.current !== media) {
      const before = previousMedia.current;
      previousMedia.current = media;
      const remainingIds = new Set(media.map((item) => item.id));
      const selected = draft?.scope === "selected"
        ? new Set(draft.selectedMediaIds)
        : null;
      const previousShared = new Map<number, PublicProfileLibraryItem>();
      for (const item of before) {
        if (!selected || selected.has(item.id)) {
          previousShared.set(item.id, item);
        }
      }
      let publicChanged = false;
      for (const item of media) {
        if (selected && !selected.has(item.id)) continue;
        const previous = previousShared.get(item.id);
        if (
          !previous || previous.title !== item.title ||
          previous.type !== item.type || previous.coverUrl !== item.coverUrl
        ) {
          publicChanged = true;
        }
        previousShared.delete(item.id);
      }
      setDraft((existing) => {
        if (!existing) return existing;
        const selectedMediaIds = existing.selectedMediaIds.filter((id) =>
          remainingIds.has(id)
        );
        return selectedMediaIds.length === existing.selectedMediaIds.length
          ? existing
          : { ...existing, selectedMediaIds };
      });
      // Polling replaces arrays; the backend receipt still enforces full freshness.
      if (publicChanged || previousShared.size > 0) {
        previewGeneration.current += 1;
        setPreview(null);
        setConsent(false);
      }
    }
  }, [media, draft]);

  useEffect(() => {
    if (preview) reviewHeading.current?.focus();
  }, [preview]);

  function invalidatePreview() {
    previewGeneration.current += 1;
    setPreview(null);
    setConsent(false);
    setFeedback("");
  }

  function handleEdit(change: Partial<PublicProfileConfiguration>) {
    if (!draft || operationController.current) return;
    setDraft({ ...draft, ...change });
    invalidatePreview();
    setError("");
  }

  async function perform(
    label: string,
    action: (signal: AbortSignal) => Promise<PublicProfileStatus | void>,
    successMessage: string,
    saveConfiguration = false,
  ): Promise<boolean> {
    if (operationController.current) return false;
    pollController.current?.abort();
    const controller = new AbortController();
    operationController.current = controller;
    setWorking(label);
    setError("");
    setFeedback("");
    try {
      const next = await action(controller.signal);
      if (controller.signal.aborted) return false;
      if (next) {
        setStatus(next);
        if (saveConfiguration) setDraft(next.configuration);
      }
      setFeedback(successMessage);
      return true;
    } catch (caught: unknown) {
      if (!controller.signal.aborted) {
        setError(messageFrom(caught));
        if (caught instanceof PublicProfileError && caught.status === 409) {
          invalidatePreview();
        }
      }
      return false;
    } finally {
      if (!controller.signal.aborted) {
        operationController.current = null;
        setWorking("");
        setRefreshGeneration((current) => current + 1);
      }
    }
  }

  async function handlePreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || avatarFile) return;
    invalidatePreview();
    const generation = previewGeneration.current;
    await perform("preview", async (signal) => {
      const next = await previewPublicProfile(draft, signal);
      if (signal.aborted) return;
      if (generation !== previewGeneration.current) {
        throw new Error(
          "The Library changed while preparing this preview. Review a fresh preview before publishing.",
        );
      }
      setPreview(next);
    }, "Preview ready. Nothing has been published by this preview.");
  }

  const bound = status?.handleLocked ?? false;
  const resumingCreate = status?.state === "paused" &&
    status.pendingAction === "create";
  const resumingRemoval = status?.state === "paused" &&
    status.pendingAction === "delete";
  const mustRecover = status?.state === "removed" ||
    (status?.state === "blocked" && status.pendingAction !== "delete") ||
    (status?.state === "paused" && !resumingCreate && !resumingRemoval);
  const recoveryMode = !resumingCreate && !resumingRemoval &&
    (recovering || mustRecover);
  const mode = resumingCreate
    ? "activate"
    : recoveryMode
    ? "recover"
    : bound
    ? "update"
    : "activate";
  const recoveryKeyReady = Boolean(status?.recoveryAvailable) &&
    status?.pendingAction !== "create" && status?.pendingAction !== "recover";
  const busy = Boolean(working);
  const restricted = status?.state === "removing" ||
    (status?.state === "blocked" && status.pendingAction === "delete") ||
    resumingRemoval;
  const publicUrl = publicProfileLink(status?.publicUrl ?? "");
  const selectedIds = new Set(draft?.selectedMediaIds ?? []);
  const filtered = media.filter((item) =>
    `${item.title} ${item.type.replaceAll("_", " ")}`.toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase())
  );

  async function handleConfirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preview || !consent || restricted) return;
    const receipt = preview.previewToken;
    const succeeded = await perform(
      mode,
      async (signal) => {
        if (mode === "recover") {
          const next = await recoverPublicProfile(
            receipt,
            recoveryInput.current?.value.trim() ?? "",
            signal,
          );
          if (!signal.aborted && recoveryInput.current) {
            recoveryInput.current
              .value = "";
          }
          return next;
        }
        if (mode === "activate") {
          const next = await activatePublicProfile(
            receipt,
            inviteInput.current?.value.trim() ?? "",
            signal,
          );
          if (!signal.aborted && inviteInput.current) {
            inviteInput.current
              .value = "";
          }
          return next;
        }
        return updatePublicProfile(receipt, signal);
      },
      mode === "recover"
        ? "Recovery requested. Wait for confirmed publication, then download the NEW recovery key. The previous saved key stops working after recovery is accepted."
        : "Request saved. Check the confirmed publication status above; queued work is not yet published.",
      true,
    );
    if (operationController.current?.signal.aborted) return;
    setPreview(null);
    setConsent(false);
    if (succeeded) {
      setRecovering(false);
    }
  }

  function handleAvatarFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    invalidatePreview();
    setError("");
    if (file && !["image/png", "image/jpeg", "image/gif"].includes(file.type)) {
      setError("Choose a PNG, JPEG, or GIF public avatar.");
      event.target.value = "";
      setAvatarFile(null);
      return;
    }
    if (file && file.size > 2 * 1024 * 1024) {
      setError("Choose a public avatar no larger than 2 MiB.");
      event.target.value = "";
      setAvatarFile(null);
      return;
    }
    setAvatarFile(file);
  }

  async function handleAvatarUpload() {
    if (!avatarFile) return;
    invalidatePreview();
    const succeeded = await perform(
      "avatar",
      (signal) => uploadPublicAvatar(avatarFile, signal),
      "Public avatar saved. If sharing is active, its update is queued for publication.",
    );
    if (succeeded) {
      setAvatarVersion((current) => current + 1);
      setAvatarFile(null);
      if (avatarInput.current) avatarInput.current.value = "";
    }
  }

  async function handleAvatarDelete() {
    invalidatePreview();
    await perform(
      "avatar",
      deletePublicAvatar,
      "Public avatar cleared. If sharing is active, its removal is queued for publication.",
    );
  }

  async function handleDownloadKey() {
    await perform(
      "download",
      async (signal) => {
        const attachment = await downloadPublicRecoveryKey(signal);
        if (signal.aborted) return;
        const url = URL.createObjectURL(attachment);
        const link = document.createElement("a");
        link.href = url;
        link.download = "honne-public-profile-recovery-key.txt";
        document.body.append(link);
        try {
          link.click();
        } finally {
          link.remove();
          setTimeout(() => URL.revokeObjectURL(url), 0);
        }
      },
      "Recovery key download requested. Store the file privately; it grants control of your public profile and is not included in Library backups.",
    );
  }

  async function handleRetry() {
    invalidatePreview();
    const succeeded = await perform(
      "retry",
      (signal) =>
        retryPublicProfile(
          retryInviteInput.current?.value.trim() ?? "",
          signal,
        ),
      "Retry saved. Wait for the hub to confirm the result.",
    );
    if (succeeded && retryInviteInput.current) {
      retryInviteInput.current.value = "";
    }
  }

  async function handleRemove() {
    if (!confirmRemoval) return;
    invalidatePreview();
    const succeeded = await perform(
      "remove",
      removePublicProfile,
      "Removal requested. Only a confirmed Removed status means the hub has hidden the profile.",
    );
    if (succeeded) setConfirmRemoval(false);
  }

  return (
    <section
      className="settings-card public-profile-settings"
      aria-labelledby="public-profile-settings-title"
      aria-busy={loading || busy}
    >
      <div className="settings-card-icon" aria-hidden="true">
        <Globe2 size={21} />
      </div>
      <div className="settings-card-copy">
        <div className="settings-card-title">
          <div>
            <h2 id="public-profile-settings-title">Community public profile</h2>
            <p>
              Share a deliberate view of your Library. No separate public login.
            </p>
          </div>
          {status && (
            <span
              className={`public-profile-state public-profile-state-${status.state}`}
              role="status"
            >
              {stateLabels[status.state]}
            </span>
          )}
        </div>
        {loading && !status && (
          <p role="status">Loading public profile settings…</p>
        )}
        {loadError && (
          <div className="public-profile-feedback" role="alert">
            <p>{loadError}</p>
            <p>Your other Settings and private Library remain available.</p>
            <button
              type="button"
              disabled={busy}
              onClick={() => setRefreshGeneration((current) => current + 1)}
            >
              Refresh public profile status
            </button>
          </div>
        )}
        {status && (
          <div className="public-profile-status-panel">
            <p>
              {resumingCreate
                ? "Your saved activation is paused. Review the current public data and confirm activation to resume the same request. No new invite or recovery key is needed."
                : resumingRemoval
                ? "Your saved removal is paused. Confirm removal below to finish it; publishing and recovery stay disabled until it is resolved."
                : status.state === "paused" &&
                    status.pendingAction === "recover"
                ? "Your saved recovery is paused. Review the current public data and use the original saved recovery key to resume that same recovery. Honne will not replace its unconfirmed credentials."
                : stateDescriptions[status.state]}
            </p>
            {status.lastPublishedAt && (
              <p>
                Last confirmed publication:{" "}
                <time dateTime={status.lastPublishedAt}>
                  {publishedTime(status.lastPublishedAt)}
                </time>
              </p>
            )}
            {publicUrl && (
              <a href={publicUrl} target="_blank" rel="noopener noreferrer">
                Open public profile{" "}
                <ExternalLink size={13} aria-hidden="true" />
              </a>
            )}
            {status.lastError && (
              <p className="public-profile-error" role="alert">
                {status.lastError}
              </p>
            )}
          </div>
        )}
        {status && !status.available && (
          <p className="public-profile-disabled">
            Community sharing is optional and is not configured on this
            installation. Ask its operator to configure the public hub to enable
            these controls. Your Library and existing Settings do not depend on
            the hub.
            {bound &&
              " Disabling the connection does not confirm removal of an existing public profile."}
          </p>
        )}
        {status?.available && draft && (
          <>
            <p className="public-profile-privacy">
              Start from a blank public identity: your private name and avatar
              are not copied. Only approved titles, types, permitted covers, and
              the optional fields below can be public. Notes, progress,
              activity, and account credentials stay private.
            </p>
            <form className="public-profile-form" onSubmit={handlePreview}>
              <fieldset disabled={busy || restricted}>
                <legend>Public identity</legend>
                <div className="public-profile-identity-fields">
                  <label className="public-profile-field">
                    Public handle
                    <input
                      name="publicHandle"
                      value={draft.handle}
                      required
                      minLength={3}
                      maxLength={32}
                      pattern="[a-z0-9][a-z0-9_\-]{1,30}[a-z0-9]"
                      autoCapitalize="none"
                      spellCheck={false}
                      autoComplete="off"
                      readOnly={bound}
                      aria-describedby="public-profile-handle-help"
                      onChange={(event) =>
                        handleEdit({ handle: event.target.value })}
                    />
                    <small id="public-profile-handle-help">
                      {bound
                        ? "The handle is fixed after activation."
                        : "3–32 lowercase letters, numbers, hyphens, or underscores. Start and end with a letter or number. Reserved handles are unavailable."}
                    </small>
                  </label>
                  <label className="public-profile-field">
                    Public display name
                    <input
                      name="publicDisplayName"
                      value={draft.displayName}
                      required
                      maxLength={80}
                      autoComplete="off"
                      onChange={(event) =>
                        handleEdit({ displayName: event.target.value })}
                    />
                  </label>
                </div>
                <label className="public-profile-field">
                  Public bio (optional)
                  <textarea
                    value={draft.bio}
                    maxLength={500}
                    rows={3}
                    onChange={(event) =>
                      handleEdit({ bio: event.target.value })}
                  />
                </label>
              </fieldset>
              <fieldset disabled={busy || restricted}>
                <legend>Library sharing policy</legend>
                <label className="public-profile-choice">
                  <input
                    type="radio"
                    name="publicScope"
                    checked={draft.scope === "selected"}
                    onChange={() => handleEdit({ scope: "selected" })}
                  />
                  <span>
                    <strong>Selected titles only</strong>
                    <small>
                      Future additions stay private until you select them.
                    </small>
                  </span>
                </label>
                <label className="public-profile-choice">
                  <input
                    type="radio"
                    name="publicScope"
                    checked={draft.scope === "all"}
                    onChange={() => handleEdit({ scope: "all" })}
                  />
                  <span>
                    <strong>Whole Library, including future titles</strong>
                    <small>
                      Every current title and each new Library addition is
                      shared automatically.
                    </small>
                  </span>
                </label>
                {draft.scope === "selected" && (
                  <div className="public-profile-library-selection">
                    <label className="public-profile-field">
                      Search Library titles to share
                      <input
                        type="search"
                        value={query}
                        onChange={(event) => {
                          setQuery(event.target.value);
                          setSelectionLimit(40);
                        }}
                      />
                    </label>
                    <p className="public-profile-result-count" role="status">
                      {selectedIds.size} selected · {filtered.length}{" "}
                      matching titles
                    </p>
                    {filtered.length === 0
                      ? (
                        <p>
                          {media.length
                            ? "No Library titles match this search."
                            : "Your Library is empty. Add titles in Library, then select them here."}
                        </p>
                      )
                      : (
                        <div
                          className="public-profile-selection-list"
                          role="group"
                          aria-label="Library titles to share"
                        >
                          {filtered.slice(0, selectionLimit).map((item) => (
                            <label
                              key={item.id}
                              className="public-profile-choice"
                            >
                              <input
                                type="checkbox"
                                checked={selectedIds.has(item.id)}
                                disabled={!selectedIds.has(item.id) &&
                                  selectedIds.size >= 5000}
                                onChange={(event) =>
                                  handleEdit({
                                    selectedMediaIds: event.target.checked
                                      ? [...selectedIds, item.id]
                                      : [...selectedIds].filter((id) =>
                                        id !== item.id
                                      ),
                                  })}
                              />
                              <span className="public-profile-entry-cover">
                                <PublicProfileImage src={item.coverUrl} />
                              </span>
                              <span>
                                <strong>{item.title}</strong>
                                <small>{item.type.replaceAll("_", " ")}</small>
                              </span>
                            </label>
                          ))}
                        </div>
                      )}
                    {filtered.length > selectionLimit && (
                      <button
                        type="button"
                        onClick={() =>
                          setSelectionLimit((current) => current + 40)}
                      >
                        Show more Library titles
                      </button>
                    )}
                    {selectedIds.size >= 5000 && (
                      <p>The public profile limit is 5,000 selected titles.</p>
                    )}
                  </div>
                )}
              </fieldset>
              <fieldset disabled={busy || restricted}>
                <legend>Optional personal fields</legend>
                <p>
                  Each starts private. Favorites only include titles allowed by
                  your sharing policy.
                </p>
                <div className="public-profile-option-grid">
                  <label className="public-profile-choice">
                    <input
                      type="checkbox"
                      checked={draft.shareStatus}
                      onChange={(event) =>
                        handleEdit({ shareStatus: event.target.checked })}
                    />
                    <span>Share status</span>
                  </label>
                  <label className="public-profile-choice">
                    <input
                      type="checkbox"
                      checked={draft.shareRating}
                      onChange={(event) =>
                        handleEdit({ shareRating: event.target.checked })}
                    />
                    <span>Share ratings</span>
                  </label>
                  <label className="public-profile-choice">
                    <input
                      type="checkbox"
                      checked={draft.shareFavorites}
                      onChange={(event) =>
                        handleEdit({ shareFavorites: event.target.checked })}
                    />
                    <span>Share favorites</span>
                  </label>
                </div>
              </fieldset>
              <div className="public-profile-actions">
                <button
                  type="submit"
                  className="primary-button"
                  disabled={busy || restricted || Boolean(avatarFile)}
                >
                  {working === "preview"
                    ? "Preparing preview…"
                    : "Review public preview"}
                </button>
                {preview && (
                  <span>Editing any setting requires a new preview.</span>
                )}
              </div>
              {avatarFile && (
                <p>
                  Use or discard the selected avatar before preparing a preview.
                </p>
              )}
            </form>
            <div className="public-profile-avatar-editor">
              <h3>Separate public avatar</h3>
              <div className="public-profile-avatar-row">
                <div className="public-profile-avatar">
                  <PublicProfileImage
                    key={avatarVersion}
                    src={status.avatarUrl}
                    avatar
                  />
                </div>
                <p>
                  PNG, JPEG, or GIF · up to 2 MiB and 4 million pixels. Choosing
                  a file does not upload it. Using or removing it updates an
                  active public profile automatically; it does not activate
                  sharing.
                </p>
              </div>
              <label className="public-profile-field">
                Choose public avatar
                <input
                  ref={avatarInput}
                  type="file"
                  accept="image/png,image/jpeg,image/gif"
                  disabled={busy || restricted}
                  onChange={handleAvatarFile}
                />
              </label>
              <div className="public-profile-actions">
                <button
                  type="button"
                  disabled={!avatarFile || busy || restricted}
                  onClick={() => void handleAvatarUpload()}
                >
                  Use public avatar
                </button>
                {avatarFile && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setAvatarFile(null);
                      if (avatarInput.current) avatarInput.current.value = "";
                    }}
                  >
                    Discard selected avatar
                  </button>
                )}
                <button
                  type="button"
                  disabled={!privatePublicAvatar(status.avatarUrl) || busy ||
                    restricted}
                  onClick={() => void handleAvatarDelete()}
                >
                  Remove public avatar
                </button>
              </div>
            </div>
            {!restricted && (
              <div className="public-profile-recovery-mode">
                {!mustRecover && !resumingCreate && (
                  <label className="public-profile-choice">
                    <input
                      type="checkbox"
                      checked={recovering}
                      disabled={busy}
                      onChange={(event) => {
                        setRecovering(event.target.checked);
                        setConsent(false);
                      }}
                    />
                    <span>
                      Recover an existing public profile with a saved key
                    </span>
                  </label>
                )}
                {recoveryMode && (
                  <>
                    <p>
                      Use the existing handle and a saved recovery key. Recovery
                      replaces the publishing authority and hides the previous
                      version until the reviewed snapshot is accepted. It cannot
                      bypass a suspension.
                    </p>
                    <div className="public-profile-field">
                      <label htmlFor="public-profile-recovery-input">
                        Recovery key
                      </label>
                      <input
                        id="public-profile-recovery-input"
                        ref={recoveryInput}
                        type="password"
                        required
                        form="public-profile-confirm-form"
                        disabled={busy}
                        autoComplete="off"
                        spellCheck={false}
                        aria-describedby="public-profile-recovery-help"
                      />
                      <small id="public-profile-recovery-help">
                        Kept only in this input and sent directly for recovery.
                        Not saved in browser storage.
                      </small>
                    </div>
                  </>
                )}
                {mode === "activate" && !resumingCreate && (
                  <label className="public-profile-field">
                    Invite code<input
                      ref={inviteInput}
                      type="password"
                      required
                      form="public-profile-confirm-form"
                      disabled={busy}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>
                )}
              </div>
            )}
            {preview && !restricted && (
              <section
                className="public-profile-review"
                aria-labelledby="public-profile-review-title"
              >
                <h3
                  id="public-profile-review-title"
                  ref={reviewHeading}
                  tabIndex={-1}
                >
                  Review before {mode === "recover"
                    ? "recovery"
                    : mode === "activate"
                    ? "activation"
                    : "updating"}
                </h3>
                <PublicProfilePreview
                  key={preview.previewToken}
                  preview={preview}
                />
                <form
                  id="public-profile-confirm-form"
                  onSubmit={handleConfirm}
                  className="public-profile-confirm-form"
                >
                  <fieldset disabled={busy}>
                    <legend>Explicit publishing consent</legend>
                    <label className="public-profile-choice">
                      <input
                        type="checkbox"
                        required
                        checked={consent}
                        onChange={(event) => setConsent(event.target.checked)}
                      />
                      <span>
                        I approve this public identity, these fields, and the
                        {" "}
                        {preview.configuration.scope === "all"
                          ? "whole-Library policy, including future titles"
                          : "selected-title policy; future titles stay private"}.
                        Anyone can browse the shared data without logging in.
                      </span>
                    </label>
                    <button
                      type="submit"
                      className="primary-button"
                      disabled={!consent || busy}
                    >
                      {busy
                        ? "Saving request…"
                        : mode === "recover"
                        ? "Confirm recovery and publish"
                        : mode === "activate"
                        ? "Activate public profile"
                        : "Confirm public profile update"}
                    </button>
                  </fieldset>
                </form>
              </section>
            )}
            {status.recoveryAvailable && (
              <div className="public-profile-key-panel">
                <h3>Save your recovery key</h3>
                <p>
                  The key grants control of this public profile. Once ownership
                  is confirmed, download it and store it privately, separate
                  from Library backups. It remains available during later
                  publication failures or pauses. Publishing credentials never
                  leave the backend.
                </p>
                <p>
                  After recovery is confirmed, download the NEW recovery key.
                  The previous saved key is no longer valid for the recovered
                  profile.
                </p>
                {!recoveryKeyReady && (
                  <p>
                    Wait for the hub to confirm ownership before downloading the
                    current key. A new key for pending recovery is not usable
                    until the hub accepts recovery.
                  </p>
                )}
                <button
                  type="button"
                  disabled={busy || !recoveryKeyReady}
                  onClick={() => void handleDownloadKey()}
                >
                  {working === "download"
                    ? "Preparing download…"
                    : "Download recovery key"}
                </button>
              </div>
            )}
            {["failed", "pending", "removing"].includes(status.state) && (
              <div className="public-profile-retry-panel">
                <h3>Retry the saved request</h3>
                <p>
                  Retry keeps the current saved sharing policy. Unsaved edits
                  above are not included. Removal retries remain removal
                  requests.
                </p>
                {!status.lastPublishedAt && status.state !== "removing" && (
                  <label className="public-profile-field">
                    Corrected invite code (if needed)<input
                      ref={retryInviteInput}
                      type="password"
                      autoComplete="off"
                      disabled={busy}
                    />
                  </label>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRetry()}
                >
                  {working === "retry"
                    ? "Saving retry…"
                    : "Retry saved request"}
                </button>
              </div>
            )}
            {bound && status.state !== "removed" && (
              <div className="public-profile-removal">
                <h3>Remove public profile</h3>
                <p>
                  Hide the profile, shared titles, and its public assets after
                  the hub confirms removal. Your Library stays intact. Copies
                  saved by other people cannot be recalled.
                </p>
                <label className="public-profile-choice">
                  <input
                    type="checkbox"
                    checked={confirmRemoval}
                    disabled={busy || status.state === "removing"}
                    onChange={(event) =>
                      setConfirmRemoval(event.target.checked)}
                  />
                  <span>
                    I want to remove this public profile, not just stop updates.
                  </span>
                </label>
                <button
                  type="button"
                  className="public-profile-danger"
                  disabled={!confirmRemoval || busy ||
                    status.state === "removing"}
                  onClick={() => void handleRemove()}
                >
                  {status.state === "removing"
                    ? "Waiting for removal confirmation"
                    : working === "remove"
                    ? "Requesting removal…"
                    : "Confirm profile removal"}
                </button>
              </div>
            )}
          </>
        )}
        {feedback && (
          <p className="public-profile-feedback" role="status">{feedback}</p>
        )}
        {error && (
          <p
            className="public-profile-feedback public-profile-error"
            role="alert"
          >
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
