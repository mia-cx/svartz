import type { SvartzTheme, ThemeComponentLoader } from "./types";
import { CONTRACT_VERSION, THEME_FEATURE_STAGES } from "./types";
import { ThemeValidationError } from "./errors";

type ThemeFactory<
  T extends Record<string, unknown> = Record<string, never>,
> = (options?: T) => SvartzTheme;

const KNOWN_THEME_KEYS = new Set<string>([
  "id",
  "version",
  "contractVersion",
  "layouts",
  "routes",
  "displayName",
  "description",
  "author",
  "homepage",
  "components",
  "capabilities",
  "requiredFeatures",
  "artifactRequirements",
  "pluginPreset",
  "socialImage",
  "structuredData",
  "pageForms",
  "faviconSvg",
  "defaults",
  "hooks",
]);

function validateComponentLoader(themeId: string, slot: string, loader: ThemeComponentLoader): void {
  if (typeof loader === "function" ||
    (loader && typeof loader === "object" && Object.hasOwn(loader, "default"))) return;

  throw new ThemeValidationError({
    themeId,
    message: `Theme component "${slot}" must be an eager module or lazy import function`,
  });
}

function validateTheme(theme: SvartzTheme): void {
  if (!theme.id || typeof theme.id !== "string") {
    throw new ThemeValidationError({
      themeId: theme.id ?? "<missing>",
      message: "Theme id must be a non-empty string",
    });
  }

  if (!theme.version || typeof theme.version !== "string") {
    throw new ThemeValidationError({
      themeId: theme.id,
      message: "Theme version must be a non-empty string",
    });
  }

  if (!theme.contractVersion || typeof theme.contractVersion !== "string") {
    throw new ThemeValidationError({
      themeId: theme.id,
      message: "Theme contractVersion must be a non-empty string",
    });
  }

  const expectedMajor = CONTRACT_VERSION.split(".")[0];
  const actualMajor = theme.contractVersion.split(".")[0];
  if (expectedMajor !== actualMajor) {
    throw new ThemeValidationError({
      themeId: theme.id,
      message: `Theme contractVersion major "${actualMajor}" does not match expected "${expectedMajor}" (contract ${CONTRACT_VERSION})`,
    });
  }

  if (!theme.layouts || typeof theme.layouts !== "object") {
    throw new ThemeValidationError({
      themeId: theme.id,
      message: "Theme must include a layouts map",
    });
  }

  if (!theme.layouts.defaultPage) {
    throw new ThemeValidationError({
      themeId: theme.id,
      message: 'Theme layouts must include a "defaultPage" slot',
    });
  }

  if (!theme.layouts.notePage) {
    throw new ThemeValidationError({
      themeId: theme.id,
      message: 'Theme layouts must include a "notePage" slot',
    });
  }

  for (const [slot, loader] of Object.entries(theme.layouts)) {
    if (loader !== undefined) validateComponentLoader(theme.id, `layouts.${slot}`, loader);
  }
  for (const [slot, loader] of Object.entries(theme.components ?? {})) {
    if (loader !== undefined) validateComponentLoader(theme.id, `components.${slot}`, loader);
  }

  if (!Array.isArray(theme.routes) || theme.routes.length === 0) {
    throw new ThemeValidationError({
      themeId: theme.id,
      message: "Theme must include at least one route",
    });
  }

  for (const route of theme.routes) {
    if (!route || typeof route.id !== "string" || route.id.trim().length === 0 ||
      typeof route.pattern !== "string" || route.pattern.trim().length === 0) {
      throw new ThemeValidationError({
        themeId: theme.id,
        message: "Theme routes need a non-empty id and pattern",
      });
    }
  }

  const noteRoute = theme.routes.find((r) => r.id === "note");
  if (!noteRoute) {
    throw new ThemeValidationError({
      themeId: theme.id,
      message: 'Theme routes must include a route with id "note"',
    });
  }

  if (!noteRoute.pattern.includes(":slug")) {
    throw new ThemeValidationError({
      themeId: theme.id,
      message: 'Theme note route pattern must contain a ":slug" segment',
    });
  }

  for (const route of theme.routes) {
    if (route.component !== undefined) {
      validateComponentLoader(theme.id, `routes.${route.id}`, route.component);
    }
  }

  if (theme.requiredFeatures !== undefined &&
    (!Array.isArray(theme.requiredFeatures) ||
      theme.requiredFeatures.some((feature) => !Object.hasOwn(THEME_FEATURE_STAGES, feature)))) {
    throw new ThemeValidationError({
      themeId: theme.id,
      message: `Theme "${theme.id}" has an unknown required feature`,
    });
  }

  if (theme.socialImage !== undefined && typeof theme.socialImage !== "function") {
    throw new ThemeValidationError({
      themeId: theme.id,
      message: "Theme socialImage must be a function returning SVG markup",
    });
  }

  if (theme.structuredData !== undefined && typeof theme.structuredData !== "function") {
    throw new ThemeValidationError({
      themeId: theme.id,
      message: "Theme structuredData must be a function returning the note's JSON-LD nodes",
    });
  }

  if (theme.faviconSvg !== undefined && typeof theme.faviconSvg !== "string") {
    throw new ThemeValidationError({
      themeId: theme.id,
      message: "Theme faviconSvg must be SVG markup",
    });
  }

  for (const key of Object.keys(theme)) {
    if (!KNOWN_THEME_KEYS.has(key)) {
      console.warn(
        `[svartz:theme] theme "${theme.id}" has unknown key "${key}"`,
      );
    }
  }
}

/**
 * Define a theme with runtime validation.
 * Accepts either a static theme object or a factory function.
 * Returns a callable factory that validates the manifest on each invocation.
 */
function defineTheme(theme: SvartzTheme): () => SvartzTheme;
function defineTheme<T extends Record<string, unknown>>(
  factory: ThemeFactory<T>,
): (options?: T) => SvartzTheme;
function defineTheme<
  T extends Record<string, unknown> = Record<string, never>,
>(
  factoryOrTheme: ThemeFactory<T> | SvartzTheme,
): (options?: T) => SvartzTheme {
  return (options) => {
    const themeInstance =
      typeof factoryOrTheme === "function"
        ? factoryOrTheme(options)
        : { ...factoryOrTheme };
    validateTheme(themeInstance);
    return themeInstance;
  };
}

export { defineTheme, validateTheme, type ThemeFactory };
