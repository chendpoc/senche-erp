import { webAction } from '@senche/constants';
import { bindAction, type WebTransport } from '@/request/transport';
export function accessApi(send: WebTransport) {
  return {
    addUser: bindAction(send, webAction.access.addUser),
    allowlistBatchImport: bindAction(send, webAction.access.allowlistBatchImport),
    allowlistCreate: bindAction(send, webAction.access.allowlistCreate),
    allowlistList: bindAction(send, webAction.access.allowlistList),
    allowlistOptions: bindAction(send, webAction.access.allowlistOptions),
    allowlistRebindPhone: bindAction(send, webAction.access.allowlistRebindPhone),
    allowlistRevoke: bindAction(send, webAction.access.allowlistRevoke),
    allowlistUnbindWechat: bindAction(send, webAction.access.allowlistUnbindWechat),
    allowlistUpdate: bindAction(send, webAction.access.allowlistUpdate),
    getMembershipAdmin: bindAction(send, webAction.access.getMembershipAdmin),
    grantPhoneAccess: bindAction(send, webAction.access.grantPhoneAccess),
    listPhoneAllowlist: bindAction(send, webAction.access.listPhoneAllowlist),
    rbacRolesCreate: bindAction(send, webAction.access.rbacRolesCreate),
    rbacRolesList: bindAction(send, webAction.access.rbacRolesList),
    rbacRolesOptions: bindAction(send, webAction.access.rbacRolesOptions),
    rbacRolesUpdate: bindAction(send, webAction.access.rbacRolesUpdate),
    reviewMembership: bindAction(send, webAction.access.reviewMembership),
    revokeInvite: bindAction(send, webAction.access.revokeInvite),
    revokePhoneAccess: bindAction(send, webAction.access.revokePhoneAccess),
    setMemberActive: bindAction(send, webAction.access.setMemberActive),
  };
}
