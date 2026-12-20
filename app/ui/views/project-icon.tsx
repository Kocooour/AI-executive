import { viewIcons } from "../navigation";

// Same accessible navigation icons on desktop and iPhone. Neutral/active colours come from the
// design-system tokens in app/lumi-navigation.css; SVGs inherit currentColor.
// The approved Lumi v1 project shape is an unfilled circle. Here it is
// decorative navigation identity, never a completion toggle. Real project
// completion controls live in project rows and remain separate.
export function ProjectIcon({ previewCircle = false }: { previewCircle?: boolean } = {}) {
  return (
    <svg className="projectGlyph" data-project-shape={previewCircle ? "circle" : "archive"}
      viewBox="0 0 16 16" width="1em" height="1em" fill="none" stroke="currentColor"
      strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {previewCircle ? (
        <circle cx="8" cy="8" r="5.6" />
      ) : (
        <>
          <rect x="1.75" y="2.5" width="12.5" height="3.5" rx="0.9" />
          <path d="M2.75 6v6.1c0 .77.63 1.4 1.4 1.4h7.7c.77 0 1.4-.63 1.4-1.4V6" />
          <path d="M6.25 8.9h3.5" />
        </>
      )}
    </svg>
  );
}

const outline = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
export function ViewIcon({ name }: { name: string }) {
  switch (name) {
    case "Home": return <svg viewBox="0 0 16 16" width="1em" height="1em" {...outline} aria-hidden="true"><path d="M2 7.2 8 2.2l6 5"/><path d="M3.6 6v7.75h8.8V6"/><path d="M6.6 13.75V9.9h2.8v3.85"/></svg>;
    case "MyPlanPreview": return <svg viewBox="0 0 16 16" width="1em" height="1em" aria-hidden="true"><path fill="currentColor" d="m8 1.4 1.96 4.06 4.44.6-3.24 3.1.8 4.42L8 11.46l-3.96 2.12.8-4.42L1.6 6.06l4.44-.6z"/></svg>;
    // Keep the existing legacy Today icon unchanged; in design v1 use
    // a distinct day icon so the star is reserved for My Plan.
    case "TodayV1": return <svg viewBox="0 0 16 16" width="1em" height="1em" {...outline} aria-hidden="true"><rect x="2.5" y="3.5" width="11" height="10.5" rx="2"/><path d="M2.5 6.5h11M5 1.8v3M11 1.8v3M5.75 9.5h4.5"/></svg>;
    case "Today": return <svg viewBox="0 0 16 16" width="1em" height="1em" aria-hidden="true"><path fill="currentColor" d="m8 1.4 1.96 4.06 4.44.6-3.24 3.1.8 4.42L8 11.46l-3.96 2.12.8-4.42L1.6 6.06l4.44-.6z"/></svg>;
    case "Projects": return <ProjectIcon />;
    case "ProjectsV1": return <ProjectIcon previewCircle />;
    case "Notes": return <svg viewBox="0 0 16 16" width="1em" height="1em" {...outline} aria-hidden="true"><path d="M3.5 1.75h6l3 3v9.5h-9z"/><path d="M9.5 1.75v3h3"/><path d="M5.75 8.25h4.5M5.75 10.75h3"/></svg>;
    case "Calendar": return <svg viewBox="0 0 16 16" width="1em" height="1em" {...outline} aria-hidden="true"><rect x="2" y="3" width="12" height="11" rx="2"/><path d="M2 6.5h12M5.25 1.5v3M10.75 1.5v3"/><path d="M5 9.25h.01M8 9.25h.01M11 9.25h.01M5 11.75h.01M8 11.75h.01" strokeWidth="2"/></svg>;
    case "Settings": return <svg viewBox="0 0 16 16" width="1em" height="1em" {...outline} aria-hidden="true"><circle cx="8" cy="8" r="2.5"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4m6.4 6.4 1.4 1.4M3.4 12.6l1.4-1.4m6.4-6.4 1.4-1.4"/><circle cx="8" cy="8" r="4.5"/></svg>;
    case "Search": return <svg viewBox="0 0 16 16" width="1em" height="1em" {...outline} strokeWidth="1.8" aria-hidden="true"><circle cx="7" cy="7" r="4.75"/><path d="m10.5 10.5 3.75 3.75"/></svg>;
    // Font-independent navigation marks. The ellipsis and thin legacy text
    // glyphs can have no fully opaque pixels at navigation size.
    case "More": return <svg viewBox="0 0 16 16" width="1em" height="1em" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1.5"/><circle cx="8" cy="8" r="1.5"/><circle cx="13" cy="8" r="1.5"/></svg>;
    case "Inbox":
    case "LegacyInbox": return <svg viewBox="0 0 16 16" width="1em" height="1em" {...outline} aria-hidden="true"><path d="M8 2.5v10M4 8.5l4 4 4-4"/></svg>;
    case "Upcoming":
    case "LegacyUpcoming": return <svg viewBox="0 0 16 16" width="1em" height="1em" {...outline} aria-hidden="true"><path d="M2.5 8h10m-4-4 4 4-4 4"/></svg>;
    case "Areas": return <svg viewBox="0 0 16 16" width="1em" height="1em" {...outline} aria-hidden="true"><circle cx="8" cy="8" r="5.6"/><circle cx="8" cy="8" r="2.4"/></svg>;
    case "Overdue": return <svg viewBox="0 0 16 16" width="1em" height="1em" {...outline} aria-hidden="true"><path d="M8 2.5v7"/><circle cx="8" cy="12.5" r="1" fill="currentColor" stroke="none"/></svg>;
    case "Anytime": return <svg viewBox="0 0 16 16" width="1em" height="1em" fill="currentColor" aria-hidden="true"><circle cx="8" cy="8" r="2.5"/></svg>;
    case "Someday": return <svg viewBox="0 0 16 16" width="1em" height="1em" {...outline} aria-hidden="true"><path d="M11.5 2.6a5.8 5.8 0 1 0 1.9 9.1A6 6 0 0 1 11.5 2.6Z"/></svg>;
    case "Completed": return <svg viewBox="0 0 16 16" width="1em" height="1em" {...outline} aria-hidden="true"><path d="m3 8 3.2 3.2L13 4.5"/></svg>;
    case "Context": return <svg viewBox="0 0 16 16" width="1em" height="1em" {...outline} aria-hidden="true"><rect x="2.5" y="2.5" width="11" height="11" rx="1"/><path d="M8 2.5v11"/></svg>;
    case "Agents": return <svg viewBox="0 0 16 16" width="1em" height="1em" {...outline} aria-hidden="true"><path d="m8 2 6 6-6 6-6-6Z"/></svg>;
    case "LegacyHome": return <svg viewBox="0 0 16 16" width="1em" height="1em" {...outline} aria-hidden="true"><path d="M2 7.2 8 2.2l6 5"/><path d="M3.6 6v7.75h8.8V6"/><path d="M6.6 13.75V9.9h2.8v3.85"/></svg>;
    default: return <>{viewIcons[name]}</>;
  }
}

/** A capture action must not depend on a font containing the fullwidth plus. */
export function CapturePlusIcon({size=24}:{size?:number}={}){
  return <svg data-capture-plus="" aria-hidden="true" focusable="false"
    viewBox="0 0 24 24" width={size} height={size}
    style={{display:"inline-block",verticalAlign:"middle",flexShrink:0}} fill="currentColor">
    <path d="M10 3h4v7h7v4h-7v7h-4v-7H3v-4h7z"/>
  </svg>;
}
