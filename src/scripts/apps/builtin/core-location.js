export function createCoreLocationApp(ctx) {
  let requestPending = false;

  const resetTile = () => {
    const tile = ctx.state.tiles.find(item => item.id === 'location');
    if (tile) tile.active = false;
    try {
      localStorage.setItem('tiles', JSON.stringify(ctx.state.tiles));
    } catch {}
    ctx.renderTiles?.();
  };

  return {
    id: 'core-location',
    name: 'Геолокация',
    hidden: true,
    tiles: [{
      id: 'location',
      label: 'Координаты',
      icon: 'my_location',
      type: 'switch',
      action: () => {
        const tile = ctx.state.tiles.find(item => item.id === 'location');
        if (!tile || requestPending) return;

        if (!navigator.geolocation) {
          resetTile();
          alert('Этот браузер не поддерживает геолокацию.');
          return;
        }

        requestPending = true;
        tile.active = true;
        ctx.renderTiles?.();

        navigator.geolocation.getCurrentPosition(
          position => {
            requestPending = false;
            resetTile();
            const { latitude, longitude, accuracy } = position.coords;
            alert(
              'Текущие координаты\n' +
              latitude.toFixed(5) + ', ' + longitude.toFixed(5) +
              '\nТочность: примерно ' + Math.round(accuracy) + ' м'
            );
          },
          error => {
            requestPending = false;
            resetTile();
            const message = error.code === error.PERMISSION_DENIED
              ? 'Доступ к местоположению запрещён в настройках браузера.'
              : error.code === error.POSITION_UNAVAILABLE
                ? 'Браузер не смог определить местоположение.'
                : 'Время ожидания геолокации истекло.';
            alert(message);
          },
          { enableHighAccuracy: false, timeout: 10000, maximumAge: 30000 }
        );
      }
    }]
  };
}
