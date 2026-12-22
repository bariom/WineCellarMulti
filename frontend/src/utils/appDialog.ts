import "./appDialog.css";

/** tone "danger" marks a destructive choice: warning icon, red rule and a red confirm button; pass the action verb as confirm. */
export type DialogOptions = { confirm?: string; cancel?: string; tone?: "danger" };

const WARNING_ICON = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>';

// In-app replacements for window.confirm / window.prompt, styled like the app and usable in the PWA.
// Built on <dialog>.showModal(): the platform gives focus trapping, Escape and the top layer.
function openDialog(message: string, input: { value: string } | null, options?: DialogOptions): Promise<string | null> {
  const it = document.documentElement.lang.startsWith("it");
  const danger = options?.tone === "danger";
  const dialog = document.createElement("dialog");
  dialog.className = danger ? "app-dialog app-dialog-danger" : "app-dialog";
  const form = document.createElement("form");
  form.method = "dialog";
  if (danger) {
    const icon = document.createElement("span");
    icon.className = "app-dialog-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = WARNING_ICON;
    form.append(icon);
  }
  const text = document.createElement("p");
  text.className = "app-dialog-message";
  text.textContent = message;
  form.append(text);
  let field: HTMLInputElement | null = null;
  if (input) {
    field = document.createElement("input");
    field.type = "text";
    field.value = input.value;
    field.setAttribute("aria-label", message);
    form.append(field);
  }
  const actions = document.createElement("div");
  actions.className = "app-dialog-actions";
  const cancel = document.createElement("button");
  cancel.type = "submit";
  cancel.value = "cancel";
  cancel.className = "secondary";
  cancel.textContent = options?.cancel ?? (it ? "Annulla" : "Cancel");
  const ok = document.createElement("button");
  ok.type = "submit";
  ok.value = "ok";
  if (danger) ok.className = "danger";
  ok.textContent = options?.confirm ?? (it ? "Conferma" : "Confirm");
  // Confirm comes first in the DOM so Enter in the prompt field submits it; CSS shows it on the right.
  actions.append(ok, cancel);
  form.append(actions);
  dialog.append(form);
  dialog.setAttribute("aria-label", message);
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(dialog.returnValue === "ok" ? (field ? field.value : "") : null);
    }, { once: true });
    dialog.showModal();
    // A destructive confirm starts on Cancel, so a stray Enter does not delete anything.
    (field ?? (danger ? cancel : ok)).focus();
  });
}

/** Cancel, Escape and closing all count as the cancel choice. */
export async function confirmDialog(message: string, options?: DialogOptions): Promise<boolean> {
  return (await openDialog(message, null, options)) !== null;
}

export function promptDialog(message: string, value = "", options?: DialogOptions): Promise<string | null> {
  return openDialog(message, { value }, options);
}
