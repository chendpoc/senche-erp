document.addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target as HTMLFormElement;
  void task(async () => {
    if (form.id === 'passwordAuth') {
      try {
        await auth.passwordLogin([
          { ...formData(form), challengeId: window.sencheAccess.challenge() },
        ]);
      } catch (error) {
        form.querySelector<HTMLInputElement>('[name=answer]')!.value = '';
        await window.sencheAccess.requestCaptcha();
        throw error;
      }
      form.reset();
      clearDesk();
      return refresh();
    }
    if (form.id === 'business-insights') return window.flowView.insights(formData(form).month);
    if (form.id === 'meeting-card') return window.flowView.productCard(formData(form).code);
    if (form.id.startsWith('xlsx-')) return window.excelView.submit(form);
    if (form.id.startsWith('flow3-')) return window.flowView.submit(form);
    if (form.id.startsWith('iam-')) return window.sencheAccess.submitAccessForm(form);
    if (form.id === 'auth') {
      const { token } = formData(form);
      await auth.webLogin([token.trim()]);
      form.reset();
      clearDesk();
      await refresh();
    }
    if (['addFlowNode', 'addFlowEdge', 'addDataset', 'reuseDataset'].includes(form.id))
      return editWorkflow(form);
    if (form.id === 'readDatasetRows') return readDatasetRows(formData(form).sampleId);
    if (form.id === 'bindPublishedForm') return bindPublishedForm(form);
    if (form.id === 'startPublishedFlow') return startPublishedFlow(form);
    if (form.id === 'publishOnsite') return publishOnsiteRelease(form);
    if (form.id === 'activateOnsite') return activateOnsiteRelease(form);
    if (form.id === 'sampleForm') await save();
    if (form.id === 'exportForm') await previewExport();
    if (form.id === 'phoneGrant') {
      const { phone, name, role } = formData(form);
      const entry = await access.grantPhoneAccess<WhitelistRow>([phone.trim(), name.trim(), role]);
      form.reset();
      await people();
      notice(
        entry.role === role
          ? entry.maskedPhone + ' 已按' + roleName(role) + '准入'
          : entry.maskedPhone + ' 已按' + roleName(entry.role) + '准入。更改岗位前请先撤销准入。',
      );
    }
    if (form.id === 'enroll') {
      const data = formData(form);
      if (!confirm('确认预录 ' + data.name + ' 为' + roleName(data.role) + '？')) return;
      await access.addUser([data]);
      await people();
      notice('岗位已登记，请核对该成员的手机号准入');
    }
  });
});
document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>('button');
  if (!b) return;
  if (b.id === 'closeForm' && !busy) {
    el<HTMLDialogElement>('editor').close();
    return;
  }
  if (!b.dataset.action && !b.dataset.tab && b.id !== 'logout') return;
  void task(async () => {
    if (b.id === 'logout') {
      await auth.webLogout();
      clearDesk();
      return;
    }
    if (b.dataset.tab) {
      tab = b.dataset.tab;
      single = '';
      await refresh();
      return;
    }
    const a = b.dataset.action,
      id = b.dataset.id || '',
      role = b.closest('tr')?.querySelector('select')?.value || 'buyer';
    if (a === 'xlsx-open') {
      tab = 'excel';
      return render();
    }
    if (a === 'xlsx-remove-column') {
      b?.closest('fieldset')?.remove();
      return;
    }
    if (a?.startsWith('xlsx-')) return window.excelView.click(a, id);
    if (a?.startsWith('flow3-')) return window.flowView.click(a, id);
    if (a === 'captcha') return window.sencheAccess.requestCaptcha();
    if (a?.startsWith('iam-')) return window.sencheAccess.accessAction(a, id);
    if (a?.startsWith('category-') || a?.startsWith('shelf-')) return changeStorage(a, id);
    if (a === 'publishWorkflow') return publishWorkflow();
    if (a === 'new' || a === 'edit') return openForm(id);
    if (a === 'refresh') return refresh();
    if (a === 'single') {
      single = id;
      tab = 'exports';
      return render();
    }
    if (a === 'download') return download();
    if (a === 'archive') {
      if (!confirm('确认归档这条样品？历史和库存记录将保留。')) return;
      await sampleApi.deleteSample([id], state!.revision);
      return refresh();
    }
    if (a === 'revokePhone') {
      const masked = b.closest('tr')?.cells[0]?.textContent || '该号码';
      if (!confirm('撤销 ' + masked + ' 的准入？该成员的小程序访问及网页登录凭证将失效。')) return;
      await access.revokePhoneAccess([id]);
    }
    if (a === 'revoke') {
      if (!confirm('撤销该邀请码？')) return;
      await access.revokeInvite([id]);
    }
    if (a === 'approve') {
      if (!confirm('确认核准此申请为' + roleName(role) + '？')) return;
      await access.reviewMembership([id, 'approve', role]);
    }
    if (a === 'reject') {
      const reason = prompt('请输入拒绝原因');
      if (!reason?.trim()) return;
      await access.reviewMembership([id, 'reject', reason.trim()]);
    }
    if (a === 'enable' || a === 'disable') {
      if (!confirm((a === 'enable' ? '恢复为' + roleName(role) : '停用') + '此成员？')) return;
      await access.setMemberActive([id, a === 'enable', role]);
    }
    await people();
  });
});
window.addEventListener('pageshow', (e) => {
  if (e.persisted) {
    clearDesk();
    void task(refresh);
  }
});
void task(async () => {
  try {
    await refresh();
  } catch (error) {
    if ((error as { status?: number }).status !== 401) throw error;
  }
});
