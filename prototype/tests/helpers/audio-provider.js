// Test-only access to the trusted Kernel audio provider principal. The actual
// consumer remains a separate app session and must hold audio.out.speaker.
export async function createAudioProviderSession(env) {
  const session = env.systemSession;
  if (!session || session.appId !== "kernel" || session.uid !== "system") {
    throw new Error("Kernel audio provider session is unavailable");
  }
  return session;
}
