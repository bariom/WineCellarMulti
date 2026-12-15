import "./appDialog.css";

// In-app replacements for window.confirm / window.prompt, styled like the app and usable in the PWA.
// Built on <dialog>.showModal(): the platform gives focus trapping, Escape and the top layer.
function openDialog(message: string, input: { value: string } | null, labels?: { confirm: string; cancel: string }): Promise<string | null> {
  const it = document.documentElement.lang.startsWith("it");
  const dialog = document.createElement("dialog");
  dialog.className = "app-dialog";
  const form = document.createElement("form");
  form.method = "dialog";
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
  cancel.textContent = labels?.cancel ?? (it ? "Annulla" : "Cancel");
  const ok = document.createElement("button");
  ok.type = "submit";
  ok.value = "ok";
  ok.textContent = labels?.confirm ?? (it ? "Conferma" : "Confirm");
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
    (field ?? ok).focus();
  });
}

/** Cancel, Escape and closing all count as the cancel choice. */
export async function confirmDialog(message: string, labels?: { confirm: string; cancel: string }): Promise<boolean> {
  return (await openDialog(message, null, labels)) !== null;
}

export function promptDialog(message: string, value = "", labels?: { confirm: string; cancel: string }): Promise<string | null> {
  return openDialog(message, { value }, labels);
}
