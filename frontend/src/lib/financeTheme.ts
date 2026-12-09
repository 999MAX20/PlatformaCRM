const preferenceKey = "platforma:finance-theme";

export type FinanceTheme = "light" | "dark";

export function getFinanceTheme(): FinanceTheme {
  return document.documentElement.dataset.financeTheme === "dark" ? "dark" : "light";
}

export function setFinanceTheme(theme: FinanceTheme) {
  document.documentElement.dataset.financeTheme = theme;
  try {
    localStorage.setItem(preferenceKey, theme);
  } catch {
    // The current page can still apply the preference when browser storage is unavailable.
  }
}

export function restoreFinanceTheme() {
  try {
    if (localStorage.getItem(preferenceKey) === "dark") {
      document.documentElement.dataset.financeTheme = "dark";
    }
  } catch {
    // The light theme is the default.
  }
}
