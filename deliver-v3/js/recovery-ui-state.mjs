export async function resolveInitialDashboardState(getSession, getLocationHash) {
  const rawHash = getLocationHash();
  const hash = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
  const hasResetToken = new URLSearchParams(hash).has("reset_token");
  const session = await getSession();

  return {
    session,
    showDashboard: Boolean(session && !hasResetToken),
  };
}

export function classifyResetValidationError(error) {
  if (error?.status === 400) {
    return { kind: "invalid" };
  }
  if (Number.isInteger(error?.status)) {
    return {
      kind: "server",
      message: "The recovery service could not validate the link. Please try again.",
    };
  }
  return {
    kind: "network",
    message: "Could not reach the recovery service. Check your connection and try again.",
  };
}
