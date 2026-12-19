// Match the sidebar gap during a drag, before pointer-up commits its visibility.
// A macOS thread pop-out has no sidebar, so its title bar starts after the native window buttons.
export const COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS =
  "[[data-popout-window-buttons]_&]:pl-[var(--desktop-window-controls-inset,90px)] [[data-sidebar-state=collapsed]:not([data-sidebar-drag-state=expanded])_&]:ps-[var(--workspace-titlebar-content-start)] [[data-sidebar-drag-state=collapsed]_&]:ps-[var(--workspace-titlebar-content-start)] max-md:[[data-sidebar-state=expanded]_&]:ps-[var(--workspace-titlebar-content-start)] [[data-sidebar-drag-state]_&]:transition-none!";

export const WORKSPACE_CONTROLS_END_CLASS = "end-[var(--workspace-controls-end)]";

// Room for the native window buttons when they sit at the bar's inline end.
export const WINDOW_CONTROLS_END_INSET_CLASS =
  "window-controls-end:pe-(--workspace-native-controls-inset)";
