const workspacePattern = /^[a-f0-9]{16}$/;

export function workspaceIdFrom(env: { SENCHE_WORKSPACE_ID?: string | undefined }): string {
  const configured = env.SENCHE_WORKSPACE_ID;
  if (!configured || !workspacePattern.test(configured)) {
    throw new Error('SENCHE_WORKSPACE_ID must be an explicit 16-character hexadecimal workspace ID');
  }
  return configured;
}
