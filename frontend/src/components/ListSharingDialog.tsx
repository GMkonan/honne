import { useEffect, useRef, useState } from "react";
import { Copy, ExternalLink, Link2 } from "lucide-react";
import type { PersonalList } from "../personalListsModel.ts";
import { mediaStatusLabel } from "../mediaTracking.ts";
import {
  activateListSharing,
  confirmedListLink,
  downloadListSharingRecovery,
  type ListSharePolicy,
  type ListSharingPreview,
  type ListSharingStatus,
  loadListSharing,
  previewListSharing,
  recoverListSharing,
  removeListSharing,
  retryListSharing,
} from "../services/listSharing.ts";
import { PersonalListDialog } from "./PersonalListDialog.tsx";
import { LibraryCover } from "./LibraryCover.tsx";
import "./ListSharingDialog.css";

const labels: Record<string, string> = {
  disabled: "Sharing off",
  pending: "Waiting for the hub",
  published: "Published",
  failed: "Needs attention",
  paused: "Sharing paused",
  removing: "Removal pending",
  removed: "Sharing disabled — removal confirmed",
  blocked: "Sharing blocked",
  ready: "Publisher connected",
};

function message(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "Could not complete this request. Please try again.";
}

export function ListSharingDialog(
  { list, onClose }: { list: PersonalList; onClose: () => void },
) {
  const [status, setStatus] = useState<ListSharingStatus | null>(null);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [working, setWorking] = useState(false);
  const [policy, setPolicy] = useState<ListSharePolicy>({
    shareStatus: false,
    shareRating: false,
  });
  const [preview, setPreview] = useState<ListSharingPreview | null>(null);
  const [consent, setConsent] = useState(false);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [renew, setRenew] = useState(false);
  const [showRecovery, setShowRecovery] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const invitation = useRef<HTMLInputElement>(null);
  const recoveryKey = useRef<HTMLInputElement>(null);
  const publisherID = useRef<HTMLInputElement>(null);
  const operation = useRef<AbortController | null>(null);
  const poll = useRef<AbortController | null>(null);
  const version = useRef(0);
  const busy = useRef(false);
  const initialized = useRef(false);
  const previewHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let mounted = true;
    let pending = false;
    async function refresh() {
      if (
        !mounted || pending || busy.current ||
        document.visibilityState !== "visible"
      ) return;
      pending = true;
      const controller = new AbortController();
      poll.current = controller;
      const current = version.current;
      try {
        const next = await loadListSharing(controller.signal);
        if (
          !mounted || controller.signal.aborted || current !== version.current
        ) return;
        setStatus(next);
        setLoadError("");
        if (!initialized.current) {
          setPolicy(
            next.shares.find((share) => share.listId === list.id)?.policy ||
              { shareStatus: false, shareRating: false },
          );
          initialized.current = true;
        }
      } catch (caught: unknown) {
        if (
          mounted && !controller.signal.aborted && current === version.current
        ) setLoadError(message(caught));
      } finally {
        pending = false;
      }
    }
    function visibility() {
      if (document.visibilityState !== "visible") poll.current?.abort();
      else void refresh();
    }
    void refresh();
    const timer = globalThis.setInterval(() => void refresh(), 3000);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      mounted = false;
      globalThis.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
      poll.current?.abort();
    };
  }, [list.id, attempt]);
  useEffect(() => () => {
    operation.current?.abort();
  }, []);
  useEffect(() => {
    if (preview) previewHeading.current?.focus();
  }, [preview]);

  async function perform(action: (signal: AbortSignal) => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    version.current++;
    poll.current?.abort();
    const controller = new AbortController();
    operation.current = controller;
    setWorking(true);
    setError("");
    setFeedback("");
    try {
      await action(controller.signal);
    } catch (caught: unknown) {
      if (!controller.signal.aborted) setError(message(caught));
    } finally {
      busy.current = false;
      if (!controller.signal.aborted) {
        setWorking(false);
        setAttempt((value) => value + 1);
      }
    }
  }

  function updatePolicy(next: ListSharePolicy) {
    setPolicy(next);
    setPreview(null);
    setConsent(false);
  }

  const share = status?.shares.find((item) => item.listId === list.id);
  const state = status?.state === "blocked" || status?.state === "paused" ||
      status?.state === "failed"
    ? status.state
    : share?.state || "disabled";
  const pending = Boolean(status?.pendingAction || share?.pendingAction);
  const link = share?.publicUrl && status
    ? confirmedListLink(share.publicUrl, status.hubUrl)
    : "";
  const canReview = !!status?.available && status.state !== "blocked" &&
    status.pendingAction !== "recover" && share?.pendingAction !== "remove";
  const needsRenewal = Boolean(share && share.state === "paused" && !link);

  return (
    <PersonalListDialog
      title={`Share ${list.name}`}
      saving={false}
      onClose={onClose}
    >
      <div className="list-sharing-body" aria-busy={working}>
        <p className="list-sharing-intro">
          <Link2 size={18} aria-hidden="true" />An unlisted, read-only link. No
          profile or account required.
        </p>
        <p>
          Anyone with the link can read and forward it. Your private Library
          stays private.
        </p>
        {loadError && (
          <div role="alert" className="error-banner">
            <p>{loadError}</p>
            <button
              type="button"
              disabled={working}
              onClick={() => setAttempt((value) => value + 1)}
            >
              Retry status
            </button>
          </div>
        )}
        {!status && !loadError && (
          <p role="status">
            Loading sharing settings…
          </p>
        )}
        {status && (
          <>
            <section
              className="list-sharing-status"
              aria-label="Sharing status"
            >
              <strong role="status">{labels[state] || state}</strong>
              {pending && (
                <p>
                  Your request is saved locally, not yet confirmed by the hub.
                </p>
              )}
              {(pending || state === "failed" || state === "paused") && (
                <p>
                  The last shared version and old link may still work until the
                  hub confirms the change.
                </p>
              )}
              {state === "published" && !pending && (
                <p>
                  The hub confirmed this link. Changes to this list update its
                  shared page automatically.
                </p>
              )}
              {state === "blocked" && (
                <p>
                  Contact the hub operator. Recovery cannot bypass a suspension.
                </p>
              )}
              {(status.lastError || share?.lastError) && (
                <p role="alert">{status.lastError || share?.lastError}</p>
              )}
              {link && (
                <div className="list-sharing-link">
                  <label>
                    Last confirmed link<input
                      readOnly
                      value={link}
                      onFocus={(event) => event.currentTarget.select()}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={working}
                    onClick={() =>
                      void perform(async (signal) => {
                        if (!navigator.clipboard?.writeText) {
                          throw new Error(
                            "Clipboard unavailable. Select and copy the confirmed link above.",
                          );
                        }
                        await navigator.clipboard.writeText(link);
                        if (!signal.aborted) {
                          setFeedback("Confirmed link copied.");
                        }
                      })}
                  >
                    <Copy size={15} aria-hidden="true" />Copy link
                  </button>
                  <a href={link} target="_blank" rel="noopener noreferrer">
                    Open<ExternalLink size={14} aria-hidden="true" />
                  </a>
                </div>
              )}
              {status.available && state === "failed" && pending &&
                status.pendingAction !== "recover" && (
                <button
                  type="button"
                  disabled={working}
                  onClick={() =>
                    void perform(async (signal) => {
                      const next = await retryListSharing(list.id, signal);
                      if (!signal.aborted) setStatus(next);
                    })}
                >
                  Retry pending request
                </button>
              )}
            </section>
            {!status.available
              ? (
                <p>
                  The instance operator has not configured a sharing hub.
                  Nothing will be published from this dialog.
                </p>
              )
              : (
                <>
                  <fieldset
                    disabled={working || !canReview}
                    className="list-sharing-options"
                  >
                    <legend>What readers can see</legend>
                    <p>
                      List name, description, titles in your saved order, media
                      types and permitted covers. Never notes, progress,
                      Activity or the rest of your Library.
                    </p>
                    <label>
                      <input
                        type="checkbox"
                        checked={policy.shareStatus}
                        onChange={(event) =>
                          updatePolicy({
                            ...policy,
                            shareStatus: event.target.checked,
                          })}
                      />Include my status
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={policy.shareRating}
                        onChange={(event) =>
                          updatePolicy({
                            ...policy,
                            shareRating: event.target.checked,
                          })}
                      />Include my ratings
                    </label>
                    <button
                      type="button"
                      data-initial-focus
                      onClick={() =>
                        void perform(async (signal) => {
                          const next = await previewListSharing(
                            list.id,
                            policy,
                            signal,
                          );
                          if (!signal.aborted) {
                            setPreview(next);
                            setConsent(false);
                            setConfirmRemoval(false);
                          }
                        })}
                    >
                      Review shared preview
                    </button>
                  </fieldset>
                  {preview && (
                    <section
                      className="list-sharing-preview"
                      aria-labelledby="sharing-preview-title"
                    >
                      <h3
                        id="sharing-preview-title"
                        ref={previewHeading}
                        tabIndex={-1}
                      >
                        Shared preview
                      </h3>
                      <h4>{preview.name}</h4>
                      {preview.description && <p>{preview.description}</p>}
                      <p>
                        {preview.entries.length}{" "}
                        {preview.entries.length === 1 ? "title" : "titles"}{" "}
                        · Saved list order
                      </p>
                      <ol>
                        {preview.entries.map((entry, index) => (
                          <li key={entry.key}>
                            <div className="list-sharing-cover">
                              <LibraryCover
                                coverUrl={entry.coverUrl}
                                priority={index < 4}
                                fallback="No cover"
                              />
                            </div>
                            <div>
                              <strong>{entry.title}</strong>
                              <span>
                                {entry.type.replaceAll("_", " ")}
                                {entry.status
                                  ? ` · ${
                                    mediaStatusLabel(entry.status, entry.type)
                                  }`
                                  : ""}
                                {entry.rating ? ` · ${entry.rating}/10` : ""}
                              </span>
                            </div>
                          </li>
                        ))}
                      </ol>
                      {!preview.entries.length && (
                        <p>
                          This list is empty. Future titles added to it will
                          become visible.
                        </p>
                      )}
                      <fieldset disabled={working || !canReview}>
                        {status.publisherId === 0 && (
                          <label>
                            Hub invitation<input
                              type="password"
                              ref={invitation}
                              autoComplete="off"
                              spellCheck={false}
                              maxLength={64}
                              placeholder="Invitation from the hub operator"
                            />
                          </label>
                        )}
                        {share && (
                          <label className="list-sharing-check">
                            <input
                              type="checkbox"
                              checked={renew || needsRenewal}
                              disabled={needsRenewal}
                              onChange={(event) => {
                                setRenew(event.target.checked);
                                setConsent(false);
                              }}
                            />Renew the read link. The old link stops working
                            only after confirmation.
                          </label>
                        )}
                        <label className="list-sharing-check">
                          <input
                            type="checkbox"
                            checked={consent}
                            onChange={(event) =>
                              setConsent(event.target.checked)}
                          />I agree to share this preview and future edits or
                          titles added to this list with anyone who has the
                          link.
                        </label>
                        <button
                          type="button"
                          className="primary"
                          disabled={!consent}
                          onClick={() =>
                            void perform(async (signal) => {
                              const next = await activateListSharing(
                                list.id,
                                preview.previewToken,
                                invitation.current?.value.trim() || "",
                                renew || needsRenewal,
                                signal,
                              );
                              if (!signal.aborted) {
                                setStatus(next);
                                setPreview(null);
                                setConsent(false);
                                setRenew(false);
                                setFeedback(
                                  "Sharing request saved. Wait for the hub to confirm publication.",
                                );
                              }
                            })}
                        >
                          {renew || needsRenewal
                            ? "Confirm link renewal"
                            : share?.active
                            ? "Confirm sharing changes"
                            : "Enable sharing"}
                        </button>
                      </fieldset>
                    </section>
                  )}
                  {share && share.state !== "removed" &&
                    share.state !== "disabled" && (
                    <section className="list-sharing-removal">
                      <h3>Disable sharing</h3>
                      <p>
                        Readers may have saved copies. Removal cannot recall
                        previously downloaded content.
                      </p>
                      <label className="list-sharing-check">
                        <input
                          type="checkbox"
                          disabled={working}
                          checked={confirmRemoval}
                          onChange={(event) =>
                            setConfirmRemoval(event.target.checked)}
                        />Stop future reads of this list and its covers.
                      </label>
                      <button
                        type="button"
                        disabled={working || !confirmRemoval ||
                          share.pendingAction === "remove"}
                        onClick={() =>
                          void perform(async (signal) => {
                            const next = await removeListSharing(
                              list.id,
                              signal,
                            );
                            if (!signal.aborted) {
                              setStatus(next);
                              setConfirmRemoval(false);
                              setPreview(null);
                              setFeedback(
                                "Removal requested. The old link may work until the hub confirms removal.",
                              );
                            }
                          })}
                      >
                        Request removal
                      </button>
                    </section>
                  )}
                  <section className="list-sharing-recovery">
                    <h3>Recovery</h3>
                    <p>
                      Keep the recovery file somewhere private. Portable Library
                      backups do not contain it. Recovering ownership retires
                      all existing list links and pauses publication until you
                      review each list again.
                    </p>
                    {status.publisherId > 0 && (
                      <p>Publisher ID: {status.publisherId}</p>
                    )}
                    {status.recoveryAvailable && (
                      <button
                        type="button"
                        disabled={working}
                        onClick={() =>
                          void perform(async (signal) => {
                            await downloadListSharingRecovery(signal);
                            if (!signal.aborted) {
                              setFeedback(
                                "Recovery file prepared for download. Store it privately.",
                              );
                            }
                          })}
                      >
                        Download recovery file
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={working}
                      aria-expanded={showRecovery}
                      onClick={() => setShowRecovery((value) => !value)}
                    >
                      Recover list publisher
                    </button>
                    {showRecovery && (
                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          void perform(async (signal) => {
                            const next = await recoverListSharing(
                              Number(publisherID.current?.value),
                              recoveryKey.current?.value.trim() || "",
                              signal,
                            );
                            if (!signal.aborted) {
                              setStatus(next);
                              if (recoveryKey.current) {
                                recoveryKey.current.value = "";
                              }
                              setPreview(null);
                              setConsent(false);
                              setShowRecovery(false);
                              setFeedback(
                                "Ownership recovery requested, not yet confirmed by the hub.",
                              );
                            }
                          });
                        }}
                      >
                        <label>
                          Saved publisher ID<input
                            ref={publisherID}
                            defaultValue={status.publisherId || ""}
                            type="number"
                            min="1"
                            step="1"
                            required
                            disabled={working}
                          />
                        </label>
                        <label>
                          Saved recovery key<input
                            ref={recoveryKey}
                            type="password"
                            autoComplete="off"
                            spellCheck={false}
                            required
                            pattern="[a-f0-9]{64}"
                            maxLength={64}
                            disabled={working}
                          />
                        </label>
                        <label className="list-sharing-check">
                          <input
                            type="checkbox"
                            required
                            disabled={working}
                          />Retire all existing list links and pause their
                          publication.
                        </label>
                        <button type="submit" disabled={working}>
                          Confirm ownership recovery
                        </button>
                      </form>
                    )}
                  </section>
                </>
              )}
          </>
        )}
        {error && <p role="alert" className="error-banner">{error}</p>}
        {working && <p role="status">Saving request…</p>}
        {feedback && <p role="status">{feedback}</p>}
      </div>
    </PersonalListDialog>
  );
}
