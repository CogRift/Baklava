export function createScreenshotApp() {
  return {
    id: 'screenshot',
    name: 'Скриншот',
    icon: 'photo_camera',
    hidden: true,
    preferredSize: { width: 560, height: 380 },
    createWindow: () => {
      const root = document.createElement('section');
      root.className = 'capture-app';
      root.innerHTML = '<div class="capture-heading"><span class="material-icons">photo_camera</span><div><h2>Снимок экрана</h2><p>Сохранить выбранный экран или окно в PNG</p></div></div>' +
        '<div class="capture-note">Браузер попросит выбрать экран, окно или вкладку. Baklava не начинает захват без твоего разрешения.</div>' +
        '<div class="capture-actions"><button type="button" class="button button-primary" data-action="capture"><span class="material-icons">camera</span> Сделать скриншот</button></div>' +
        '<p class="capture-status" aria-live="polite">Готово к захвату</p>';

      const button = root.querySelector('[data-action="capture"]');
      const status = root.querySelector('.capture-status');
      let busy = false;

      const capture = async () => {
        if (busy) return;
        if (!navigator.mediaDevices?.getDisplayMedia) {
          status.textContent = 'Захват экрана не поддерживается этим браузером. Открой сайт по HTTPS или localhost.';
          return;
        }

        busy = true;
        button.disabled = true;
        status.textContent = 'Ожидание выбора экрана…';
        let stream = null;
        try {
          stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
          const track = stream.getVideoTracks()[0];
          if (!track) throw new Error('В потоке нет видеодорожки');
          const video = document.createElement('video');
          video.muted = true;
          video.playsInline = true;
          video.srcObject = stream;
          await video.play();

          if (!video.videoWidth || !video.videoHeight) {
            await new Promise(resolve => {
              video.addEventListener('loadedmetadata', resolve, { once: true });
              window.setTimeout(resolve, 1200);
            });
          }
          if (!video.videoWidth || !video.videoHeight) throw new Error('Не удалось получить кадр выбранного экрана');

          const canvas = document.createElement('canvas');
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);

          const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
          if (!blob) throw new Error('Не удалось сформировать PNG');
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = 'baklava-screenshot-' + new Date().toISOString().replace(/[:.]/g, '-') + '.png';
          document.body.appendChild(link);
          link.click();
          link.remove();
          window.setTimeout(() => URL.revokeObjectURL(url), 10000);
          status.textContent = 'Скриншот сохранён: ' + canvas.width + ' × ' + canvas.height;
        } catch (error) {
          status.textContent = error?.name === 'NotAllowedError'
            ? 'Захват отменён или разрешение не выдано.'
            : 'Не удалось сделать скриншот: ' + (error?.message || 'неизвестная ошибка');
        } finally {
          stream?.getTracks().forEach(track => track.stop());
          busy = false;
          button.disabled = false;
        }
      };

      button.addEventListener('click', capture);
      root.cleanup = () => { busy = false; };
      return root;
    }
  };
}
