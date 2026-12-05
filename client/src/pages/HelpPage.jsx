import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  HelpCircle,
  Search,
  Sparkles,
} from "lucide-react";

import { useAuth } from "../context/AuthContext";
import { getEffectiveRole } from "../utils/roles";
import AuthPicture from "../components/AuthPicture";
import { MENTOR_HELP_SECTIONS, STUDENT_HELP_SECTIONS } from "../data/helpGuides";

export default function HelpPage() {
  const { user: currentUser } = useAuth();
  const effectiveRole = getEffectiveRole(currentUser);
  const isMentor = effectiveRole === "mentor";

  const sections = isMentor ? MENTOR_HELP_SECTIONS : STUDENT_HELP_SECTIONS;
  const portalLabel = isMentor ? "Faculty Mentor Guide" : "Student Guide";

  const [searchQuery, setSearchQuery] = useState("");
  const [selectedSectionId, setSelectedSectionId] = useState("all");

  const filteredSections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sections.filter((section) => {
      if (selectedSectionId !== "all" && section.id !== selectedSectionId) {
        return false;
      }
      if (!q) return true;
      const haystack = [
        section.badge,
        section.title,
        section.summary,
        section.callout,
        ...(section.steps || []),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [sections, searchQuery, selectedSectionId]);

  return (
    <div className="space-y-6 text-neutral-950 dark:text-white">
      {/* Header Banner (Matches CollabX Sage / Off-White Surface Tokens) */}
      <div className="flex flex-col justify-between gap-4 rounded-[28px] border border-[#D4DFD7] bg-[#FAFBF9] p-6 shadow-2xs lg:flex-row lg:items-center dark:border-white/12 dark:bg-[#08080A]">
        <div className="flex items-start gap-3.5">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-[#D4DFD7] bg-[#EFF4F0] text-[#1E6B4B] dark:border-white/15 dark:bg-[#101014] dark:text-[#A3E635]">
            <HelpCircle size={22} />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md border border-[#D4DFD7] bg-[#EFF4F0] px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-[#1E6B4B] dark:border-white/15 dark:bg-[#101014] dark:text-[#A3E635]">
                {portalLabel}
              </span>
              <span className="text-[11px] font-semibold text-neutral-500 dark:text-neutral-400">
                {sections.length} step-by-step walkthroughs
              </span>
            </div>
            <h1 className="mt-1.5 text-xl font-extrabold tracking-tight text-neutral-950 dark:text-white">
              CollabX {isMentor ? "Faculty Mentor" : "Student"} Help Center
            </h1>
            <p className="mt-1 text-xs leading-relaxed text-neutral-600 dark:text-neutral-400">
              {isMentor
                ? "Simple step-by-step guides for your Faculty Mentor portal: teams, weekly updates, meetings, requirement approvals, and announcements."
                : "Simple step-by-step guides for Students & Team Leaders: login, teams, tasks, weekly updates, meetings, and Requirement Hub."}
            </p>
          </div>
        </div>

        <div className="relative w-full lg:w-72">
          <Search
            size={14}
            className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-neutral-400"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search help topic, e.g. login, mentor..."
            className="w-full rounded-xl border border-black/15 bg-white py-2.5 pl-9 pr-3 text-xs font-medium text-neutral-900 outline-none focus:border-black/35 dark:border-white/15 dark:bg-[#101014] dark:text-white dark:focus:border-white/35"
          />
        </div>
      </div>

      {/* Quick Section Filter Pills */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setSelectedSectionId("all")}
          className={`cursor-pointer rounded-full border px-3.5 py-1.5 text-xs font-bold transition ${
            selectedSectionId === "all"
              ? "border-[#141A17] bg-[#141A17] text-[#BEF264] dark:border-[#A3E635] dark:bg-[#A3E635] dark:text-[#090D0B]"
              : "border-black/12 bg-white text-neutral-700 hover:border-black/30 dark:border-white/15 dark:bg-[#101014] dark:text-neutral-300"
          }`}
        >
          All Topics ({sections.length})
        </button>
        {sections.map((section) => {
          const active = selectedSectionId === section.id;
          return (
            <button
              key={section.id}
              type="button"
              onClick={() => setSelectedSectionId(section.id)}
              className={`cursor-pointer rounded-full border px-3.5 py-1.5 text-xs font-bold transition ${
                active
                  ? "border-[#141A17] bg-[#141A17] text-[#BEF264] dark:border-[#A3E635] dark:bg-[#A3E635] dark:text-[#090D0B]"
                  : "border-black/12 bg-white text-neutral-700 hover:border-black/30 dark:border-white/15 dark:bg-[#101014] dark:text-neutral-300"
              }`}
            >
              {section.title}
            </button>
          );
        })}
      </div>

      {/* Guide Cards */}
      {filteredSections.length === 0 ? (
        <div className="rounded-2xl border border-black/12 bg-white p-8 text-center dark:border-white/12 dark:bg-[#08080A]">
          <BookOpen size={24} className="mx-auto text-neutral-400" />
          <p className="mt-2 text-sm font-bold text-neutral-900 dark:text-white">
            No help topics matched "{searchQuery}"
          </p>
          <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
            Try clearing your search or choosing All Topics above.
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {filteredSections.map((section) => (
            <section
              key={section.id}
              id={section.id}
              className="rounded-2xl border border-black/12 bg-white p-5 shadow-2xs sm:p-6 dark:border-white/12 dark:bg-[#08080A]"
            >
              {/* Section Header */}
              <div className="flex flex-col justify-between gap-3 border-b border-black/10 pb-4 sm:flex-row sm:items-center dark:border-white/10">
                <div>
                  <span className="inline-flex items-center gap-1 rounded-md border border-[#D4DFD7] bg-[#EFF4F0] px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#1E6B4B] dark:border-white/15 dark:bg-[#101014] dark:text-[#A3E635]">
                    {section.badge}
                  </span>
                  <h2 className="mt-1.5 text-lg font-extrabold tracking-tight text-neutral-950 dark:text-white">
                    {section.title}
                  </h2>
                  <p className="mt-0.5 text-xs text-neutral-600 dark:text-neutral-400">
                    {section.summary}
                  </p>
                </div>

                {section.route && (
                  <Link
                    to={section.route}
                    className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-full bg-[#141A17] px-4 py-2 text-xs font-bold text-[#BEF264] transition hover:bg-[#1E6B4B] hover:text-white sm:self-center dark:bg-[#A3E635] dark:text-[#090D0B] dark:hover:bg-[#22C55E]"
                  >
                    <span>{section.routeLabel || "Open Page"}</span>
                    <ArrowRight size={13} />
                  </Link>
                )}
              </div>

              {/* Steps + Screenshots Layout */}
              <div className="mt-4 grid gap-5 lg:grid-cols-12">
                {/* Crisp Numbered Steps */}
                <div className="space-y-3 lg:col-span-6">
                  <ol className="space-y-2.5">
                    {section.steps.map((stepText, idx) => (
                      <li
                        key={idx}
                        className="flex items-start gap-2.5 rounded-xl border border-black/8 bg-neutral-50/80 p-3 dark:border-white/10 dark:bg-[#101014]"
                      >
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#141A17] text-[11px] font-extrabold text-[#BEF264] dark:bg-[#A3E635] dark:text-[#090D0B]">
                          {idx + 1}
                        </span>
                        <p className="text-xs leading-relaxed text-neutral-800 dark:text-neutral-200">
                          {stepText}
                        </p>
                      </li>
                    ))}
                  </ol>

                  {section.callout && (
                    <div className="flex items-start gap-2 rounded-xl border border-[#D4DFD7] bg-[#EFF4F0]/80 px-3.5 py-2.5 text-xs text-[#1E6B4B] dark:border-[#2E4237] dark:bg-[#13211B] dark:text-[#A3E635]">
                      <Sparkles size={14} className="mt-0.5 shrink-0" />
                      <p className="font-semibold leading-relaxed">
                        <strong className="font-extrabold">What to look for:</strong>{" "}
                        {section.callout}
                      </p>
                    </div>
                  )}
                </div>

                {/* Real Compressed Portal Screenshots */}
                <div
                  className={`grid gap-3 lg:col-span-6 ${
                    section.screenshots.length > 1 ? "sm:grid-cols-2 lg:grid-cols-1" : ""
                  }`}
                >
                  {section.screenshots.map((shot) => (
                    <figure
                      key={shot.webp}
                      className="overflow-hidden rounded-xl border border-black/12 bg-neutral-50 dark:border-white/12 dark:bg-[#101014]"
                    >
                      <AuthPicture
                        webpSrc={shot.webp}
                        fallbackSrc={shot.fallback}
                        alt={shot.caption}
                        loading="lazy"
                        className="block h-auto w-full object-cover"
                      />
                      <figcaption className="flex items-start gap-1.5 border-t border-black/10 px-3 py-2 text-[11px] font-medium text-neutral-600 dark:border-white/10 dark:text-neutral-300">
                        <CheckCircle2
                          size={12}
                          className="mt-0.5 shrink-0 text-[#1E6B4B] dark:text-[#A3E635]"
                        />
                        <span>{shot.caption}</span>
                      </figcaption>
                    </figure>
                  ))}
                </div>
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
