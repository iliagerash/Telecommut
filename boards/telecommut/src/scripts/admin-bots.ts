/**
 * Traffic → Bots (ADMIN_FIXES_PLAN.md §6.2): the icons under each subnet and ASN,
 * the "add listed subnets to $cloud_bots" batch (§6.2.1), the AI prompt, and the
 * Challenge / Block menu on a selected part of a user agent. Event delegation
 * only: the section can be swapped in place.
 */
import { busy, openDialog, toast } from './admin.ts';

type Preview = {
  ruleName: string; before: string; after: string; summary: string; expect: string; length: number;
  items?: { value: string; state: string; detail?: string }[]; listCount?: number; listLimit?: number; comment?: string;
};
type ApplyAnswer = { ok: boolean; message?: string; preview?: Preview; label?: string };

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

// --- Logs (drill-down rows of a prefix or an ASN) -----------------------------------------------
async function showLogs(by: string, value: string, w: string) {
  const title = `${w === 'yesterday' ? 'Yesterday' : 'Today'} Logs for ${by === 'asn' ? `AS${value}` : value}`;
  const body = document.createElement('div');
  body.innerHTML = '<p class="muted">Loading…</p>';
  openDialog(title, body, undefined, true);
  const res = await fetch(`/admin/traffic/rows?${new URLSearchParams({ by, value, w, host: new URL(location.href).searchParams.get('host') ?? '' })}`, { credentials: 'same-origin' });
  body.innerHTML = res.ok ? await res.text() : `<p class="bad">HTTP ${res.status}</p>`;
}

// --- WAF actions: preview in a dialog, then apply -------------------------------------------------
interface WafRequest { action: string; kind: string; value: string; values?: string[]; asn?: string; comment?: string }

async function wafAction(req: WafRequest, trigger?: HTMLButtonElement | null) {
  const params = new URLSearchParams({ action: req.action, kind: req.kind, value: req.value });
  if (req.values?.length) params.set('values', req.values.join(','));
  if (req.asn) params.set('asn', req.asn);
  if (req.comment) params.set('comment', req.comment);
  const release = busy(trigger ?? null);
  let answer: ApplyAnswer;
  try {
    const res = await fetch(`/admin/waf/apply?${params}`, { credentials: 'same-origin', headers: { accept: 'application/json' } });
    answer = await res.json();
  } catch (err) {
    release();
    toast(`Preview failed: ${err instanceof Error ? err.message : String(err)}`, false);
    return;
  }
  release();
  const p = answer.preview;
  if (!answer.ok || !p) {
    if (p?.items) openDialog(answer.label ?? 'WAF', itemsTable(p) + `<p class="bad">${esc(answer.message)}</p>`);
    else toast(answer.message ?? 'Not possible.', false);
    return;
  }
  const body = document.createElement('div');
  body.innerHTML = `
    <p>Destination: <strong>${esc(p.ruleName)}</strong> · ${esc(p.summary)}${p.length ? ` · ${p.length} characters` : ''}${p.listCount ? ` · ${p.listCount} of ${p.listLimit} items after` : ''}</p>
    ${p.items ? itemsTable(p) + (p.comment ? `<p><small>Comment on each item: <strong>${esc(p.comment)}</strong></small></p>` : '') : `
      ${p.before ? `<p><small>Current</small></p><pre>${esc(p.before)}</pre>` : ''}
      <p><small>New</small></p><pre>${esc(p.after)}</pre>`}
    <div class="grid">
      <label>Reason (for the log)<input name="reason" maxlength="200" /></label>
      <label>Expires After (days, empty = never)<input name="days" type="number" min="0" /></label>
    </div>
    <p class="muted"><small>It applies to every host of the zone${req.action === 'cloud-bots' ? ', and to every zone whose rules use the list' : ''}.</small></p>`;
  openDialog(answer.label ?? 'WAF', body, [
    { label: 'Cancel', secondary: true },
    {
      label: 'Apply',
      run: async (button) => {
        const form = new FormData();
        for (const [k, v] of Object.entries({ action: req.action, kind: req.kind, value: req.value, values: req.values?.join(',') ?? '', asn: req.asn ?? '', comment: req.comment ?? '', expect: p.expect })) form.set(k, v);
        form.set('reason', (body.querySelector<HTMLInputElement>('input[name=reason]')?.value ?? '').trim());
        form.set('days', body.querySelector<HTMLInputElement>('input[name=days]')?.value ?? '');
        const done = busy(button);
        try {
          const res = await fetch('/admin/waf/apply', { method: 'POST', body: form, credentials: 'same-origin', headers: { accept: 'application/json' } });
          const r: ApplyAnswer = await res.json();
          done();
          toast(r.message ?? (r.ok ? 'Done.' : 'Failed.'), r.ok);
          if (r.ok) {
            markCovered(req, `${req.action === 'cloud-bots' ? '$cloud_bots' : req.action} · just now`);
            stamp = null; // our own change: take the new stamp as the baseline
            void poll();
          }
          return r.ok ? true : false;
        } catch (err) {
          done();
          toast(`Apply failed: ${err instanceof Error ? err.message : String(err)}`, false);
          return false;
        }
      },
    },
  ]);
}

function itemsTable(p: Preview): string {
  if (!p.items) return '';
  return `<table><thead><tr><th>Subnet</th><th>State</th></tr></thead><tbody>${p.items
    .map((i) => `<tr><td><code>${esc(i.value)}</code></td><td class="${i.state === 'add' ? 'ok' : 'muted'}">${esc(i.state === 'add' ? 'to add' : i.state)}${i.detail ? `: ${esc(i.detail)}` : ''}</td></tr>`)
    .join('')}</tbody></table>`;
}

/** Greys the rows an applied action covers, with a badge, until the next reload. */
function markCovered(req: WafRequest, label: string) {
  // Subnet rows, and for an ASN rule the network rows (data-asn only) too.
  const rows = document.querySelectorAll<HTMLTableRowElement>(req.kind === 'asn' ? '#bots tr[data-asn]' : '#bots tr[data-subnet]');
  const values = new Set(req.values?.length ? req.values : [req.value]);
  rows.forEach((tr) => {
    const hit = req.kind === 'asn' ? tr.dataset.asn === req.value : req.kind === 'ua' ? false : values.has(tr.dataset.subnet ?? '');
    if (!hit || tr.classList.contains('covered')) return;
    tr.classList.add('covered');
    const badge = document.createElement('span');
    badge.className = `badge ${req.action === 'cloud-bots' ? 'list' : 'waf'}`;
    badge.textContent = label;
    tr.cells[0]?.appendChild(badge);
  });
  updateCloudIcons();
}

// --- "Add listed subnets to $cloud_bots" per ASN: shown when ≥ 2 uncovered subnets are listed ---------
function listedSubnets(asn: string): string[] {
  const out = new Set<string>();
  document.querySelectorAll<HTMLTableRowElement>(`#bots tr[data-asn="${CSS.escape(asn)}"]:not(.covered)`).forEach((tr) => tr.dataset.subnet && out.add(tr.dataset.subnet));
  return [...out];
}

function updateCloudIcons() {
  document.querySelectorAll<HTMLButtonElement>('#bots button[data-cloud-asn]').forEach((b) => {
    const n = listedSubnets(b.dataset.cloudAsn ?? '').length;
    b.hidden = n < 2;
    b.title = `Add ${n} listed subnets of AS${b.dataset.cloudAsn} to $cloud_bots`;
  });
}

// --- AI prompt ----------------------------------------------------------------------------------
async function aiPrompt(asn: string, org: string, trigger: HTMLButtonElement) {
  const release = busy(trigger);
  try {
    const res = await fetch(`/admin/traffic/asn-prompt?${new URLSearchParams({ asn, org })}`, { credentials: 'same-origin', headers: { accept: 'application/json' } });
    const data = (await res.json()) as { ok: boolean; message?: string; prompt?: string; yesterday?: number; today?: number };
    release();
    if (!data.ok || !data.prompt) return toast(data.message ?? 'No prompt.', false);
    const body = document.createElement('div');
    body.innerHTML = `<p class="muted"><small>AS${esc(asn)}: ${data.yesterday} requests yesterday, ${data.today} today</small></p>`;
    const area = document.createElement('textarea');
    area.readOnly = true;
    area.value = data.prompt;
    body.appendChild(area);
    openDialog('AI Analysis Prompt', body, [
      { label: 'Close', secondary: true },
      {
        label: 'Copy to Clipboard',
        run: async (b) => {
          await navigator.clipboard.writeText(area.value).catch(() => (area.select(), document.execCommand('copy')));
          b.textContent = 'Copied!';
          setTimeout(() => (b.textContent = 'Copy to Clipboard'), 2000);
          return false;
        },
      },
    ]);
  } catch (err) {
    release();
    toast(`Prompt failed: ${err instanceof Error ? err.message : String(err)}`, false);
  }
}

// --- Clicks -------------------------------------------------------------------------------------
document.addEventListener('click', (ev) => {
  const t = ev.target as HTMLElement;
  const logs = t.closest<HTMLButtonElement>('#bots button[data-logs]');
  if (logs) return void showLogs(logs.dataset.logs!, logs.dataset.value!, logs.dataset.w!);
  const waf = t.closest<HTMLButtonElement>('#bots button[data-waf]');
  if (waf && !waf.disabled) return void wafAction({ action: waf.dataset.waf!, kind: waf.dataset.kind!, value: waf.dataset.value!, comment: waf.dataset.comment }, waf);
  const cloud = t.closest<HTMLButtonElement>('#bots button[data-cloud-asn]');
  if (cloud) {
    const asn = cloud.dataset.cloudAsn!;
    const values = listedSubnets(asn);
    return void wafAction({ action: 'cloud-bots', kind: 'cidr', value: values[0] ?? '', values, asn, comment: cloud.dataset.comment }, cloud);
  }
  const ai = t.closest<HTMLButtonElement>('#bots button[data-ai-asn]');
  if (ai) return void aiPrompt(ai.dataset.aiAsn!, ai.dataset.org ?? '', ai);
});

// --- A selected part of a user agent: Challenge UA / Block UA -------------------------------------
let menu: HTMLDivElement | null = null;
const hideMenu = () => {
  menu?.remove();
  menu = null;
};
document.addEventListener('mouseup', (ev) => {
  setTimeout(() => {
    const sel = window.getSelection();
    const text = (sel?.toString() ?? '').replace(/\s+/g, ' ').trim();
    const node = sel?.anchorNode instanceof Element ? sel.anchorNode : sel?.anchorNode?.parentElement;
    const section = document.getElementById('bots');
    if (!section || !node?.closest('#bots .ua-cell') || text.length < 4 || text.length > 200) return;
    hideMenu();
    menu = document.createElement('div');
    menu.id = 'ua-menu';
    const add = (label: string, action: string, on: boolean) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.disabled = !on;
      if (!on) b.title = 'No destination set (Settings)';
      b.addEventListener('mousedown', (e) => e.stopPropagation());
      b.addEventListener('click', () => {
        hideMenu();
        void wafAction({ action, kind: 'ua', value: text });
      });
      menu!.appendChild(b);
    };
    add('Challenge UA', 'challenge-ua', Boolean(section.dataset.destChallengeUa));
    add('Block UA', 'block-ua', Boolean(section.dataset.destBlockUa));
    const e = ev as MouseEvent;
    menu.style.left = `${Math.min(e.clientX, window.innerWidth - 230)}px`;
    menu.style.top = `${e.clientY + 12}px`;
    document.body.appendChild(menu);
  }, 0);
});
document.addEventListener('mousedown', (e) => {
  if (menu && !menu.contains(e.target as Node)) hideMenu();
});
window.addEventListener('scroll', hideMenu, { passive: true });

// --- WAF changes made from any board of the zone: poll the stamp every 60 s and on tab focus ------
let stamp: string | null = null;
async function poll() {
  if (!document.getElementById('bots')?.dataset.wafOn) return;
  try {
    const res = await fetch('/admin/waf/status', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return;
    const { stamp: now } = (await res.json()) as { stamp: string };
    const note = document.getElementById('waf-changed');
    if (stamp !== null && now !== stamp && note) note.hidden = false;
    stamp = now;
  } catch {
    // offline: try again later
  }
}

updateCloudIcons();
document.addEventListener('admin:refreshed', updateCloudIcons);
void poll();
setInterval(poll, 60_000);
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && poll());

// --- Popovers ---------------------------------------------------------------------------------------
// A popover inside a table is cut by the table's scroll wrapper (overflow-x: auto clips vertically too), so it is placed
// against the viewport when it opens: below the label, above it when there is no room, kept inside the window.
function placePopover(ev: Event): void {
  const pop = (ev.target as Element | null)?.closest?.<HTMLElement>('.pop');
  const body = pop?.querySelector<HTMLElement>(':scope > .pop-body');
  if (!pop || !body) return;
  const r = pop.getBoundingClientRect();
  body.style.position = 'fixed';
  body.style.right = 'auto';
  body.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - body.offsetWidth - 8))}px`;
  // Touching the label (no gap), so the pointer can move into the popover and select text.
  const fitsBelow = r.bottom + body.offsetHeight <= window.innerHeight - 8;
  body.style.top = `${fitsBelow || r.top < body.offsetHeight + 8 ? r.bottom : r.top - body.offsetHeight}px`;
}
document.addEventListener('mouseover', placePopover);
document.addEventListener('focusin', placePopover);
