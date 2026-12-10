import { webAction } from '@senche/constants';
import { bindAction, type WebTransport } from '@/request/transport';
export function authApi(send: WebTransport) {
  return {
    captcha: bindAction(send, webAction.auth.captcha),
    passwordLogin: bindAction(send, webAction.auth.passwordLogin),
    webProfile: bindAction(send, webAction.auth.webProfile),
    webLogin: bindAction(send, webAction.auth.webLogin),
    webLogout: bindAction(send, webAction.auth.webLogout),
  };
}
