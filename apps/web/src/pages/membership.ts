async function people() {
  const [r, numbers] = await Promise.all([
    access.getMembershipAdmin<Roster>(),
    access.listPhoneAllowlist<WhitelistRow[]>(),
  ]);
  const active = r.invites.filter((i) => !i.revoked && i.expires > Date.now());
  el('workspace').innerHTML =
    '<h1>成员与准入</h1><section class="panel"><h2>手机号白名单</h2><p>成员须使用名单内的手机号完成微信授权。外部买手可查看本人提交的样品，内部买手可查看本仓库其他人提交的样品。</p>' +
    '<form id="phoneGrant" class="filters">' +
    input(
      'phone',
      '中国大陆手机号',
      '',
      true,
      'tel',
      'inputmode="numeric" pattern="1[3-9][0-9]{9}" maxlength="11" autocomplete="off"',
    ) +
    input('name', '姓名（选填）', '', false, 'text', 'maxlength="32" autocomplete="off"') +
    '<label>买手身份<select name="role">' +
    options(buyerRoles) +
    '</select></label>' +
    '<button class="primary">添加或恢复准入</button></form>' +
    table(
      ['手机号', '姓名', '买手身份', '状态', '操作'],
      numbers.map((n) =>
        tr(
          escapeText(n.maskedPhone),
          escapeText(n.name || '—'),
          escapeText(roleName(n.role)),
          n.active ? '允许进入' : '已撤销',
          n.active ? button('revokePhone', '撤销准入', n.id, 'danger') : '重新填写号码可恢复',
        ),
      ),
    ) +
    '</section>' +
    '<section class="panel"><details><summary>预设微信成员岗位</summary><p>预设成员完成白名单手机号验证后即可进入。</p><form id="enroll" class="filters">' +
    input('name', '姓名', '', true, 'text', 'maxlength="32"') +
    input('openId', '本小程序 OpenID', '', true, 'text', 'pattern="[A-Za-z0-9_\\-]{20,128}"') +
    '<label>岗位<select name="role">' +
    options(roles) +
    '</select></label><button>预设岗位</button></form></details></section>' +
    '<section class="panel"><h2>待处理的历史邀请与申请</h2>' +
    active
      .map(
        (i) =>
          '<p>邀请 ' +
          escapeText(i.id) +
          ' · ' +
          escapeText(new Date(i.expires).toLocaleString()) +
          ' 到期 ' +
          button('revoke', '撤销', i.id) +
          '</p>',
      )
      .join('') +
    table(
      ['申请人', '核准岗位', '操作'],
      r.applications.map((a) =>
        tr(
          escapeText(a.name),
          '<select aria-label="核准岗位">' + options(roles) + '</select>',
          button('approve', '批准', a.id) + ' ' + button('reject', '拒绝', a.id),
        ),
      ),
    ) +
    '</section>' +
    '<section class="panel"><h2>已登记成员</h2>' +
    table(
      ['姓名', '岗位', '状态', '操作'],
      r.users.map((u) =>
        tr(
          escapeText(u.name),
          escapeText(roleName(u.role)),
          u.active ? '已启用' : '已停用',
          u.id === r.currentId
            ? '当前账号'
            : u.active
              ? button('disable', '停用', u.id)
              : '<select aria-label="恢复岗位">' +
                options(roles, u.role) +
                '</select> ' +
                button('enable', '恢复', u.id),
        ),
      ),
    ) +
    '</section>';
}
