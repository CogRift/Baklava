export function createScreenrecordApp() {
  return {
    id: 'screenrecord',
    name: 'Запись экрана',
    icon: 'screen_record',
    hidden: true,
    preferredSize: { width: 620, height: 480 },
    createWindow: () => {
      const root = document.createElement('section');
      root.className = 'capture-app capture-record-app';
      root.innerHTML = '<div class="capture-heading"><span class="material-icons">screen_record</span><div><h2>Запись экрана</h2><p>Записать выбранный экран или вкладку в WebM</p></div></div>' +
        '<div class="capture-note">Перед началом браузер запросит разрешение. Запись можно остановить здесь или через системное уведомление браузера.</div>' +
        '<div class="capture-actions"><button type="button" class="button button-primary" data-action="start"><span class="material-icons">fiber_manual_record</span> Начать запись</button>' +
        '<button type="button" class="button button-danger" data-action="stop" disabled><span class="material-icons">stop</span> Остановить</button></div>' +
        '<div class="capture-record-indicator" hidden><span></span> Идёт запись</div>' +
        '<p class="capture-status" aria-live="polite">Готово к записи</p>';

      const startButton = root.querySelector('[data-action="start"]');
      const stopButton = root.querySelector('[data-action="stop"]');
      const status = root.querySelector('.capture-status');
      const indicator = root.querySelector('.capture-record-indicator');
      let stream = null;
      let recorder = null;
      let chunks = [];

      const stopTracks = () => {
        stream?.getTracks().forEach(track => track.stop());
        stream = null;
      };

      const saveRecording = () => {
        if (!chunks.length) {
          status.textContent = 'Запись не содержит данных.';
          return;
        }
        const blob = new Blob(chunks, { type: recorder?.mimeType || 'video/webm' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'baklava-recording-' + new Date().toISOString().replace(/[:.]/g, '-') + '.webm';
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 15000);
        status.textContent = 'Запись сохранена (' + Math.round(blob.size / 1024) + ' КБ).';
      };

      const finish = () => {
        indicator.hidden = true;
        startButton.disabled = false;
        stopButton.disabled = true;
        stopTracks();
      };

      const stop = () => {
        if (recorder && recorder.state !== 'inactive') recorder.stop();
        else finish();
      };

      const start = async () => {
        if (!navigator.mediaDevices?.getDisplayMedia || typeof MediaRecorder === 'undefined') {
          status.textContent = 'Запись экрана не поддерживается этим браузером.';
          return;
        }
        startButton.disabled = true;
        status.textContent = 'Ожидание выбора экрана…';
        chunks = [];
        try {
          stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
          const mimeType = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
            .find(type => MediaRecorder.isTypeSupported(type));
          recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
          recorder.addEventListener('dataavailable', event => {
            if (event.data?.size) chunks.push(event.data);
          });
          recorder.addEventListener('stop', () => {
            saveRecording();
            finish();
          }, { once: true });
          recorder.addEventListener('error', event => {
            status.textContent = 'Ошибка записи: ' + (event.error?.message || 'неизвестная ошибка');
            finish();
          });
          stream.getVideoTracks()[0]?.addEventListener('ended', stop, { once: true });
          recorder.start(500);
          indicator.hidden = false;
          stopButton.disabled = false;
          status.textContent = 'Запись активна. Нажми «Остановить», чтобы сохранить файл.';
        } catch (error) {
          stopTracks();
          startButton.disabled = false;
          status.textContent = error?.name === 'NotAllowedError'
            ? 'Запись отменена или разрешение не выдано.'
            : 'Не удалось начать запись: ' + (error?.message || 'неизвестная ошибка');
        }
      };

      startButton.addEventListener('click', start);
      stopButton.addEventListener('click', stop);
      root.cleanup = () => {
        if (recorder && recorder.state !== 'inactive') recorder.stop();
        else stopTracks();
      };
      return root;
    }
  };
}
