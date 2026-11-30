import { useCallback, useEffect, useRef, useState } from "react";
import { LoaderCircle, MessageSquare, MoreHorizontal, Send, Shield, Trash2 } from "lucide-react";

import api from "../../services/api";
import { getSocket } from "../../services/socket";
import { useAuth } from "../../context/AuthContext";
import { isDirectorUser } from "../../utils/roles";
import { formatDateTime, getErrorMessage, getInitials } from "../../utils/portalHelpers";
import { ErrorAlert } from "./PortalUI";
import { ChatDeleteSheet, useChatLongPress } from "./ChatMessageDelete";

export default function EmbeddedProjectChat({ projectId, projectTitle }) {
  const { user } = useAuth();
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [sheetMessage, setSheetMessage] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const messagesListRef = useRef(null);

  const { cancel: cancelLongPress, getTouchHandlers } = useChatLongPress(
    (msgItem) => setSheetMessage(msgItem),
    480,
  );

  const isDirector = isDirectorUser(user);
  const currentUserId = String(user?.id || user?._id || "");

  const mountedRef = useRef(true);
  const activeProjectRef = useRef(projectId);
  activeProjectRef.current = projectId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadMessages = useCallback(async () => {
    const reqProjectId = projectId;
    if (!reqProjectId || isDirector) return;
    setLoading(true);
    setError("");
    try {
      const res = await api.get(`/messages/${reqProjectId}`, {
        params: { channel: "official" },
      });
      if (!mountedRef.current || activeProjectRef.current !== reqProjectId) return;
      setMessages(res.data.messages || res.data.data || []);
    } catch (err) {
      if (!mountedRef.current || activeProjectRef.current !== reqProjectId) return;
      setError(getErrorMessage(err, "Unable to load official team chat."));
    } finally {
      if (mountedRef.current && activeProjectRef.current === reqProjectId) {
        setLoading(false);
      }
    }
  }, [projectId, isDirector]);

  useEffect(() => {
    loadMessages();
  }, [loadMessages]);

  useEffect(() => {
    if (!projectId || isDirector) return undefined;
    const socket = getSocket();
    if (!socket) return undefined;

    socket.emit("join_project", { projectId: Number(projectId), channel: "official" });

    const handleNew = (payload) => {
      const msg = payload?.message || payload;
      if (!msg || String(msg.projectId || msg.project_id || msg.project) !== String(projectId)) {
        return;
      }
      if ((msg.channel || "official") !== "official") return;
      const msgId = String(msg.id || msg._id || "");
      if (!msgId) return;
      setMessages((prev) => {
        if (prev.some((m) => String(m.id || m._id) === msgId)) return prev;
        return [...prev, msg];
      });
    };

    const handleDeleted = (payload) => {
      const targetId = String(payload?.messageId || payload?.id || payload?._id || "");
      if (!targetId) return;
      setMessages((prev) => prev.filter((m) => String(m.id || m._id) !== targetId));
      setConfirmDeleteId((prev) => (String(prev) === targetId ? null : prev));
      setSheetMessage((prev) =>
        prev && String(prev.id || prev._id) === targetId ? null : prev,
      );
    };

    socket.on("chat:message:new", handleNew);
    socket.on("chat:message:deleted", handleDeleted);

    return () => {
      socket.emit("leave_project", { projectId: Number(projectId), channel: "official" });
      socket.off("chat:message:new", handleNew);
      socket.off("chat:message:deleted", handleDeleted);
    };
  }, [projectId, isDirector]);

  useEffect(() => {
    if (!confirmDeleteId) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        setConfirmDeleteId(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [confirmDeleteId]);

  // Scroll ONLY the inner chat messages list — never scroll the outer page window
  useEffect(() => {
    const el = messagesListRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [messages.length]);

  if (isDirector) {
    return (
      <div className="rounded-3xl border border-rose-500/30 bg-rose-500/10 p-6 text-center text-sm font-semibold text-rose-700 dark:text-rose-300">
        Director accounts operate in read-only executive mode and do not have access to project chat channels.
      </div>
    );
  }

  const handleSend = async (e) => {
    e.preventDefault();
    const content = text.trim();
    if (!content || sending) return;
    setSending(true);
    setError("");
    try {
      const res = await api.post(`/messages/${projectId}`, {
        content,
        channel: "official",
      });
      const created = res.data.data || res.data.messageData;
      if (created) {
        const cid = String(created.id || created._id);
        setMessages((prev) => (prev.some((m) => String(m.id || m._id) === cid) ? prev : [...prev, created]));
      }
      setText("");
    } catch (err) {
      setError(getErrorMessage(err, "Unable to send message."));
    } finally {
      setSending(false);
    }
  };

  const handleDeleteOwn = async (messageId) => {
    if (!projectId || !messageId || deletingId) return;
    setDeletingId(messageId);
    setError("");
    try {
      await api.delete(`/messages/${projectId}/messages/${messageId}`);
      setMessages((prev) => prev.filter((m) => String(m.id || m._id) !== String(messageId)));
      setConfirmDeleteId(null);
      setSheetMessage((prev) =>
        prev && String(prev.id || prev._id) === String(messageId) ? null : prev,
      );
    } catch (err) {
      setError(getErrorMessage(err, "Unable to delete message."));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="flex h-[520px] flex-col overflow-hidden rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xs">
      <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-2xl bg-[var(--accent-subtle)] text-[var(--accent-text)]">
            <Shield size={17} />
          </div>
          <div>
            <p className="text-sm font-extrabold text-[var(--text-primary)]">
              Official Team Channel{projectTitle ? ` · ${projectTitle}` : ""}
            </p>
            <p className="text-[11px] text-[var(--text-muted)]">
              Real-time Mentor &amp; Team communication (Student unofficial squad chat stays strictly private)
            </p>
          </div>
        </div>
      </div>

      {error && (
        <div className="p-3">
          <ErrorAlert message={error} onDismiss={() => setError("")} />
        </div>
      )}

      <div
        ref={messagesListRef}
        onScroll={cancelLongPress}
        className="flex-1 space-y-3 overflow-y-auto p-5 scrollbar-thin"
      >
        {loading ? (
          <div className="flex h-full items-center justify-center gap-2 text-sm text-[var(--text-muted)]">
            <LoaderCircle size={18} className="animate-spin text-[#15803D] dark:text-[#A3E635]" />
            <span>Loading official messages...</span>
          </div>
        ) : messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <MessageSquare size={28} className="text-[var(--text-muted)]" />
            <p className="mt-2 text-sm font-semibold text-[var(--text-primary)]">No messages yet</p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              Start an official update or review thread with the team below.
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const msgId = String(msg.id || msg._id || "");
            const senderId = String(msg.sender?.id || msg.sender?._id || msg.sender_id || "");
            const isMe = senderId === currentUserId;
            const senderName = msg.sender?.name || msg.sender_name || "Member";
            const senderRole = msg.sender?.role || "";
            return (
              <div
                key={msgId}
                className={`flex items-end gap-2.5 ${isMe ? "justify-end" : "justify-start"}`}
              >
                {!isMe && (
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--bg-surface-subtle)] text-[10px] font-bold text-[var(--text-primary)]">
                    {getInitials(senderName)}
                  </div>
                )}
                <div
                  {...getTouchHandlers(msg, isMe)}
                  style={isMe ? { WebkitTouchCallout: "none" } : undefined}
                  className={`group max-w-[78%] rounded-2xl px-4 py-2.5 text-sm shadow-2xs ${
                    isMe
                      ? "select-none sm:select-text rounded-br-sm bg-[#141A17] text-white dark:bg-[#1E3A2A] dark:text-slate-100"
                      : "rounded-bl-sm border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] text-[var(--text-primary)]"
                  }`}
                >
                  <div className="mb-1 flex items-center justify-between gap-3 text-[10px] font-bold opacity-80">
                    <span>
                      {isMe ? "You" : senderName}
                      {senderRole ? ` · ${senderRole}` : ""}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span>{formatDateTime(msg.createdAt || msg.created_at)}</span>
                      {isMe && (
                        <>
                          {confirmDeleteId === msgId ? (
                            <div
                              role="alert"
                              aria-label="Confirm message deletion"
                              className="hidden items-center gap-1 rounded-full border border-rose-300/40 bg-rose-500/20 px-2 py-0.5 text-[10px] font-bold text-white shadow-2xs sm:inline-flex"
                            >
                              <span className="opacity-95">Delete?</span>
                              <button
                                type="button"
                                disabled={deletingId === msgId}
                                onClick={() => handleDeleteOwn(msgId)}
                                aria-label="Confirm delete message"
                                className="rounded px-1.5 py-0.5 bg-rose-600 text-white transition hover:bg-rose-700 cursor-pointer disabled:opacity-50"
                              >
                                {deletingId === msgId ? "..." : "Yes"}
                              </button>
                              <button
                                type="button"
                                disabled={deletingId === msgId}
                                onClick={() => setConfirmDeleteId(null)}
                                aria-label="Cancel delete message"
                                className="rounded px-1.5 py-0.5 text-white/90 transition hover:text-white hover:underline cursor-pointer"
                              >
                                No
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(msgId)}
                              title="Delete message"
                              aria-label="Delete message"
                              className="hidden rounded p-0.5 opacity-0 transition hover:text-rose-400 focus:opacity-100 group-hover:opacity-100 cursor-pointer sm:inline-flex"
                            >
                              <Trash2 size={11} />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setSheetMessage(msg)}
                            title="Message options"
                            aria-label="Message actions"
                            className="inline-flex h-5 w-5 items-center justify-center rounded-full text-white/80 transition hover:bg-white/15 hover:text-white sm:hidden"
                          >
                            <MoreHorizontal size={12} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  <p className="whitespace-pre-wrap break-words leading-relaxed">
                    {msg.content || msg.message}
                  </p>
                </div>
              </div>
            );
          })
        )}
      </div>

      <form
        onSubmit={handleSend}
        className="flex items-center gap-2.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3.5"
      >
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={2000}
          placeholder="Send an official message to this team..."
          className="flex-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-input)] px-4 py-2.5 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[#15803D] dark:focus:border-[#22C55E]"
        />
        <button
          type="submit"
          disabled={sending || !text.trim()}
          className="inline-flex h-10 items-center gap-2 rounded-full bg-[#141A17] px-5 text-xs font-bold text-[#BEF264] transition hover:bg-[#1E6B4B] hover:text-white dark:bg-[#A3E635] dark:text-[#090D0B] dark:hover:bg-[#22C55E] disabled:opacity-50"
        >
          {sending ? <LoaderCircle size={15} className="animate-spin" /> : <Send size={15} />}
          <span>Send</span>
        </button>
      </form>

      <ChatDeleteSheet
        open={Boolean(sheetMessage)}
        message={sheetMessage}
        deleting={Boolean(
          sheetMessage && deletingId === String(sheetMessage.id || sheetMessage._id || ""),
        )}
        onConfirm={() =>
          sheetMessage && handleDeleteOwn(String(sheetMessage.id || sheetMessage._id || ""))
        }
        onClose={() => setSheetMessage(null)}
      />
    </div>
  );
}
