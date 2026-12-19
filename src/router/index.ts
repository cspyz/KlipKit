import { lazy } from "react";
import { createHashRouter } from "react-router";
import Clipboard from "@/pages/Clipboard";

const Preference = lazy(() => {
  return import("@/pages/Preference");
});
const Onboarding = lazy(() => {
  return import("@/pages/Onboarding");
});
const ContextMenu = lazy(() => {
  return import("@/pages/ContextMenu");
});
const ContextSubmenu = lazy(() => {
  return import("@/pages/ContextMenu").then((module) => {
    return { default: module.ContextSubmenu };
  });
});
const Preview = lazy(() => {
  return import("@/pages/Preview");
});
const ImageViewer = lazy(() => {
  return import("@/pages/ImageViewer");
});
const Update = lazy(() => {
  return import("@/pages/Update");
});

export const router = createHashRouter([
  {
    Component: Clipboard,
    path: "/",
  },
  {
    Component: Preference,
    path: "/preference",
  },
  {
    Component: Onboarding,
    path: "/onboarding",
  },
  {
    Component: ContextMenu,
    path: "/context-menu",
  },
  {
    Component: ContextSubmenu,
    path: "/context-submenu",
  },
  {
    Component: Preview,
    path: "/preview",
  },
  {
    Component: ImageViewer,
    path: "/image-viewer",
  },
  {
    Component: Update,
    path: "/update",
  },
]);
