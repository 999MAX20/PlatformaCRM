import { createRoot } from "react-dom/client";
import { I18nProvider } from "../../src/lib/i18n";
import { ActionConfirmProvider } from "../../src/components/actions/ActionConfirmProvider";
import { PurchaseEntry } from "../../src/features/procurement/PurchaseEntry";
import "@fontsource-variable/manrope";
import "../../src/styles.css";

createRoot(document.getElementById("root")!).render(
  <I18nProvider><ActionConfirmProvider><PurchaseEntry businessId={1} /></ActionConfirmProvider></I18nProvider>,
);
