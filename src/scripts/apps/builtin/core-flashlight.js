export function createCoreFlashlightApp(ctx) {
  let stream = null;
  let track = null;
  const fallbackOverlay = on => {
    const overlay = document.getElementById('brightness-overlay');
    if (!overlay) return;
    overlay.style.backgroundColor = on ? '#fff' : 'black';
    overlay.style.opacity = on ? '1' : '0';
  };
  const releaseCamera = async () => {
    if (track?.applyConstraints) {
      try { await track.applyConstraints({ advanced: [{ torch: false }] }); } catch {}
    }
    stream?.getTracks().forEach(mediaTrack => mediaTrack.stop());
    stream = null;
    track = null;
    fallbackOverlay(false);
  };
  return {
    id: 'core-flashlight', name: 'Фонарик', hidden: true,
    tiles: [{
      id: 'flashlight', label: 'Фонарик', icon: 'flashlight_on', type: 'switch',
      action: async () => {
        const tile = ctx.state.tiles.find(item => item.id === 'flashlight');
        if (!tile) return;
        if (!tile.active) { await releaseCamera(); return; }
        if (!navigator.mediaDevices?.getUserMedia) { fallbackOverlay(true); return; }
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
          track = stream.getVideoTracks()[0] || null;
          const capabilities = track?.getCapabilities?.();
          if (track?.applyConstraints && capabilities?.torch) {
            await track.applyConstraints({ advanced: [{ torch: true }] });
            fallbackOverlay(false);
          } else {
            stream?.getTracks().forEach(mediaTrack => mediaTrack.stop());
            stream = null; track = null; fallbackOverlay(true);
          }
        } catch (error) {
          stream?.getTracks().forEach(mediaTrack => mediaTrack.stop());
          stream = null; track = null; fallbackOverlay(true);
          console.info('[Baklava:flashlight] Используется экранный свет', error);
        }
      }
    }]
  };
}
