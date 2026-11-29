/* One styled confirmation for the whole app (there is no window.confirm / alert / prompt anywhere: a test checks).
   confirmDialog({ title, message, confirm: 'Delete deck', cancel?: 'Cancel', danger?: true, extra?: 'Another action' }) -> Promise<boolean | 'extra'>
   `extra` adds a second, equally clear action between Cancel and the main one; choosing it resolves 'extra' (truthy: it is a yes too).
   A modal <dialog>: the browser traps focus inside it and returns it to the opener on close. Focus starts on Cancel (the safe
   choice), Esc and a click on the backdrop cancel, Enter on the focused button does what it says. A bottom sheet on phones
   (640 px and narrower); with reduced motion there is no animation. Text is set with textContent only. */
export function confirmDialog({ title, message = '', confirm = 'OK', cancel = 'Cancel', danger = true, extra = '' } = {}) {
  return new Promise((resolve) => {
    const opener = document.activeElement;
    const dlg = document.createElement('dialog');
    dlg.className = 'dlg confirm-dlg'; dlg.setAttribute('role', 'alertdialog');
    const h = document.createElement('h2'); h.id = 'cf-h'; h.textContent = title;
    const p = document.createElement('p'); p.id = 'cf-p'; p.className = 'muted'; p.textContent = message;
    dlg.setAttribute('aria-labelledby', 'cf-h'); dlg.setAttribute('aria-describedby', 'cf-p');
    const acts = document.createElement('div'); acts.className = 'dlg-actions';
    const no = document.createElement('button'); no.type = 'button'; no.className = 'btn'; no.textContent = cancel; no.id = 'cf-cancel';
    const yes = document.createElement('button'); yes.type = 'button'; yes.className = 'btn ' + (danger ? 'danger-solid' : 'primary'); yes.textContent = confirm; yes.id = 'cf-ok';
    const alt = extra ? Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: extra, id: 'cf-extra' }) : null;
    if (cancel === null) acts.append(yes); else acts.append(...[no, alt, yes].filter(Boolean));   // cancel: null = a notice with one button
    dlg.append(h, p, acts);
    let result = false;
    yes.onclick = () => { result = true; dlg.close(); };
    no.onclick = () => dlg.close();
    if (alt) alt.onclick = () => { result = 'extra'; dlg.close(); };
    dlg.addEventListener('keydown', (e) => {   // keep Tab inside: wrap from the last button to the first and back
      if (e.key !== 'Tab') return;
      const btns = [...dlg.querySelectorAll('button')], first = btns[0], last = btns.at(-1);
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });   // the backdrop is the dialog element itself
    dlg.addEventListener('close', () => { dlg.remove(); try { opener?.isConnected && opener.focus?.({ preventScroll: true }); } catch {} resolve(result); });
    document.body.append(dlg); dlg.showModal(); no.focus();
  });
}
