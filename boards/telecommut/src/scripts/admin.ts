/**
 * The /admin client script (ADMIN_FIXES_PLAN.md §1.1), loaded by layouts/Admin.astro.
 * Vanilla, event delegation only (sections it refreshes are swapped in place,
 * so nothing may be bound to individual elements).
 *
 *   <form method="post" data-ajax>               posts with fetch, expects JSON:
 *                                                { ok, message?, reload?, redirect? }
 *     data-refresh="#a, #b"                      after success, re-reads this page and swaps
 *                                                those elements in (default: the whole <main>;
 *                                                "none": no refresh)
 *     data-confirm="Text?"                       confirm dialog first (also on the submit button)
 *     data-confirm-input="reason"                the dialog asks for a value, sent as that field
 *     data-confirm-placeholder="Reason"
 *   A button busy for more than a second shows a ticking seconds counter.
 *   <x data-copy="text">                         click copies the text
 *   Forms without data-ajax still get the confirm dialog.
 */

type Result = { ok: boolean; message?: string; reload?: boolean; redirect?: string };

// --- Messages (one toast area for the page) -------------------------------------------------
function toast(text: string, ok: boolean) {
  let box = document.getElementById('admin-toast');
  if (!box) {
    box = document.createElement('div');
    box.id = 'admin-toast';
    box.setAttribute('role', 'status');
    document.body.appendChild(box);
  }
  const item = document.createElement('p');
  item.className = ok ? 'ok' : 'bad';
  item.textContent = text;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'toast-close';
  close.setAttribute('aria-label', 'Close');
  close.textContent = '×';
  close.addEventListener('click', () => item.remove());
  item.appendChild(close);
  box.appendChild(item);
  // Errors stay until closed; successes fade.
  if (ok) setTimeout(() => item.remove(), 6000);
}
export { toast };

// --- Confirm dialog ---------------------------------------------------------------------------
function confirmDialog(message: string, input?: { placeholder: string; value?: string }): Promise<{ ok: boolean; value: string }> {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'admin-dialog';
    const article = document.createElement('article');
    const p = document.createElement('p');
    p.textContent = message;
    article.appendChild(p);
    let field: HTMLInputElement | null = null;
    if (input) {
      field = document.createElement('input');
      field.placeholder = input.placeholder;
      field.value = input.value ?? '';
      article.appendChild(field);
    }
    const footer = document.createElement('footer');
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'secondary';
    cancel.textContent = 'Cancel';
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.textContent = 'Confirm';
    footer.appendChild(cancel);
    footer.appendChild(ok);
    article.appendChild(footer);
    dlg.appendChild(article);
    document.body.appendChild(dlg);
    const done = (result: boolean) => {
      dlg.close();
      dlg.remove();
      resolve({ ok: result, value: field?.value.trim() ?? '' });
    };
    cancel.addEventListener('click', () => done(false));
    ok.addEventListener('click', () => done(true));
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      done(false);
    });
    field?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        done(true);
      }
    });
    dlg.showModal();
    (field ?? ok).focus();
  });
}
export { confirmDialog };

// --- General dialog (logs, previews, prompts) ------------------------------------------------------
export interface DialogAction {
  label: string;
  secondary?: boolean;
  /** Return false to keep the dialog open. */
  run?: (button: HTMLButtonElement) => unknown | Promise<unknown>;
}

/** Opens a modal with a title, a body and buttons (default: Close); returns a function that closes it. */
export function openDialog(title: string, body: Node | string, actions: DialogAction[] = [{ label: 'Close', secondary: true }], wide = false): () => void {
  const dlg = document.createElement('dialog');
  dlg.className = `admin-dialog${wide ? ' wide' : ''}`;
  const article = document.createElement('article');
  const h = document.createElement('h3');
  h.textContent = title;
  article.appendChild(h);
  const content = document.createElement('div');
  content.className = 'dialog-body';
  if (typeof body === 'string') content.innerHTML = body;
  else content.appendChild(body);
  article.appendChild(content);
  const footer = document.createElement('footer');
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  for (const a of actions) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = a.label;
    if (a.secondary) b.className = 'secondary';
    b.addEventListener('click', async () => {
      const keep = a.run ? await a.run(b) : undefined;
      if (keep !== false) close();
    });
    footer.appendChild(b);
  }
  article.appendChild(footer);
  dlg.appendChild(article);
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    close();
  });
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) close(); // a click on the backdrop
  });
  document.body.appendChild(dlg);
  dlg.showModal();
  return close;
}

// --- Busy button with a seconds counter ---------------------------------------------------------
export function busy(button: HTMLButtonElement | null): () => void {
  if (!button) return () => undefined;
  const label = button.textContent ?? '';
  // An icon button has no text: its SVG must survive, and it gets no counter.
  const html = button.innerHTML;
  const started = Date.now();
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  const tick = label.trim()
    ? setInterval(() => {
        const s = Math.floor((Date.now() - started) / 1000);
        if (s >= 1) button.textContent = `${label.replace(/…$/, '')}… ${s} s`;
      }, 250)
    : null;
  return () => {
    if (tick) clearInterval(tick);
    button.disabled = false;
    button.removeAttribute('aria-busy');
    button.innerHTML = html;
  };
}

// --- Refresh parts of the page from a fresh GET -------------------------------------------------
export async function refresh(selectors: string | null) {
  if (selectors === 'none') return;
  const res = await fetch(location.href, { credentials: 'same-origin', cache: 'no-store' });
  if (!res.ok) return location.reload();
  const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
  const list = (selectors || 'main').split(',').map((s) => s.trim()).filter(Boolean);
  for (const sel of list) {
    const fresh = doc.querySelectorAll(sel);
    const current = document.querySelectorAll(sel);
    if (fresh.length !== current.length) return location.reload();
    current.forEach((el, i) => el.replaceWith(document.importNode(fresh[i], true)));
  }
  document.dispatchEvent(new CustomEvent('admin:refreshed'));
}

/** POSTs a form (or any FormData) and handles the JSON answer; returns it. */
export async function post(url: string, body: FormData, button?: HTMLButtonElement | null, refreshSel?: string | null): Promise<Result | null> {
  const release = busy(button ?? null);
  try {
    const res = await fetch(url, { method: 'POST', body, credentials: 'same-origin', headers: { accept: 'application/json' } });
    const type = res.headers.get('content-type') ?? '';
    const data: Result = type.includes('json') ? await res.json() : { ok: res.ok, message: res.ok ? 'Done.' : `HTTP ${res.status}` };
    if (data.redirect) {
      location.href = data.redirect;
      return data;
    }
    if (data.reload) {
      location.reload();
      return data;
    }
    release();
    if (data.message) toast(data.message, data.ok);
    if (data.ok && refreshSel !== undefined) await refresh(refreshSel);
    return data;
  } catch (err) {
    release();
    toast(`Request failed: ${err instanceof Error ? err.message : String(err)}`, false);
    return null;
  }
}

// --- Form submits -------------------------------------------------------------------------------
const confirmed = new WeakSet<HTMLFormElement>();
document.addEventListener('submit', async (ev) => {
  const form = ev.target as HTMLFormElement;
  const submitter = (ev as SubmitEvent).submitter as HTMLButtonElement | null;
  const ajax = form.hasAttribute('data-ajax');
  const message = submitter?.dataset.confirm ?? form.dataset.confirm;
  const inputName = submitter?.dataset.confirmInput ?? form.dataset.confirmInput;
  if (!ajax && (!message || confirmed.has(form))) {
    confirmed.delete(form);
    return; // a plain form, confirmed or without a question
  }
  ev.preventDefault();
  let extra = '';
  if (message) {
    const answer = await confirmDialog(message, inputName ? { placeholder: submitter?.dataset.confirmPlaceholder ?? form.dataset.confirmPlaceholder ?? '' } : undefined);
    if (!answer.ok) return;
    extra = answer.value;
  }
  if (!ajax) {
    if (inputName) {
      const hidden = document.createElement('input');
      hidden.type = 'hidden';
      hidden.name = inputName;
      hidden.value = extra;
      form.appendChild(hidden);
    }
    confirmed.add(form);
    form.requestSubmit(submitter ?? undefined);
    return;
  }
  const body = new FormData(form, submitter ?? undefined);
  if (inputName) body.set(inputName, extra);
  await post(form.getAttribute('action') || location.pathname + location.search, body, submitter ?? form.querySelector('button[type=submit], button:not([type])'), form.dataset.refresh ?? null);
});

// --- Copy to clipboard ----------------------------------------------------------------------------
document.addEventListener('click', (ev) => {
  const el = (ev.target as HTMLElement).closest<HTMLElement>('[data-copy]');
  if (!el) return;
  ev.preventDefault();
  void navigator.clipboard.writeText(el.dataset.copy ?? '').then(
    () => toast(`Copied ${(el.dataset.copy ?? '').slice(0, 80)}`, true),
    () => toast('Copy failed', false),
  );
});

// --- A company's details in a modal: <a data-employer="<id>" href="/admin/users?…"> (the href is for a new tab) ---------------
document.addEventListener('click', async (ev) => {
  const link = (ev.target as HTMLElement).closest<HTMLAnchorElement>('a[data-employer]');
  if (!link || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.button !== 0) return;
  ev.preventDefault();
  try {
    const res = await fetch(`/admin/employer-info?id=${encodeURIComponent(link.dataset.employer ?? '')}`, { headers: { Accept: 'application/json' }, cache: 'no-store' });
    const info = (await res.json()) as { title?: string; html?: string; error?: string };
    if (!res.ok || !info.html) throw new Error(info.error ?? 'failed');
    openDialog(info.title ?? 'Company', info.html);
  } catch (err) {
    toast(err instanceof Error && err.message !== 'failed' ? err.message : 'The company could not be loaded.', false);
  }
});

// --- Quick edit (✎): <button data-edit-op="title" data-edit-id data-edit-kind data-edit-value data-edit-target="#sel"> ----
document.addEventListener('click', async (ev) => {
  const b = (ev.target as HTMLElement).closest<HTMLButtonElement>('button[data-edit-op]');
  if (!b) return;
  ev.preventDefault();
  const answer = await confirmDialog(b.dataset.editLabel ?? 'Edit:', { placeholder: '', value: b.dataset.editValue ?? '' });
  if (!answer.ok || !answer.value || answer.value === b.dataset.editValue) return;
  const body = new FormData();
  body.set('op', b.dataset.editOp!);
  body.set('id', b.dataset.editId ?? '');
  body.set('kind', b.dataset.editKind ?? '');
  body.set('value', answer.value);
  const r = await post(location.pathname + location.search, body, null, 'none');
  if (r?.ok) {
    b.dataset.editValue = answer.value;
    const target = b.dataset.editTarget ? document.querySelector(b.dataset.editTarget) : null;
    if (target) target.textContent = answer.value;
  }
});

// --- A checkbox that switches a view: <input type="checkbox" data-nav-on="url" data-nav-off="url"> -------------
document.addEventListener('change', (ev) => {
  const el = ev.target as HTMLInputElement;
  if (el.dataset?.navOn === undefined) return;
  location.href = el.checked ? el.dataset.navOn : (el.dataset.navOff ?? location.pathname);
});

// --- "Check all" for a group: <input type="checkbox" data-check-all="name"> --------------------------------------
document.addEventListener('change', (ev) => {
  const el = ev.target as HTMLInputElement;
  const name = el.dataset?.checkAll;
  if (!name) return;
  document.querySelectorAll<HTMLInputElement>(`input[type=checkbox][name="${CSS.escape(name)}"]`).forEach((c) => (c.checked = el.checked));
});
