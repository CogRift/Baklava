export function createKernel() {
  const definitions = new Map();
  const status = new Map();
  const errors = [];
  let phase = 'created';
  let order = [];
  let startPromise = null;

  const kernel = Object.create(null);

  Object.defineProperties(kernel, {
    phase: { enumerable: true, get: () => phase },
    moduleOrder: { enumerable: true, get: () => order.map(module => module.id) },
    hasDegradedModules: { enumerable: true, get: () => errors.length > 0 || [...status.values()].some(value => value.state !== 'ready') }
  });

  kernel.defineModule = (id, definition = {}) => {
    if (phase !== 'created') throw new Error('Нельзя регистрировать модуль после запуска ядра: ' + id);
    if (!id || typeof id !== 'string') throw new TypeError('У модуля должен быть строковый id');
    if (definitions.has(id)) throw new Error('Модуль уже зарегистрирован: ' + id);
    if (definition.register && typeof definition.register !== 'function') throw new TypeError('register должен быть функцией: ' + id);
    if (definition.initialize && typeof definition.initialize !== 'function') throw new TypeError('initialize должен быть функцией: ' + id);

    definitions.set(id, {
      id,
      requires: Array.isArray(definition.requires) ? [...definition.requires] : [],
      optionalRequires: Array.isArray(definition.optionalRequires) ? [...definition.optionalRequires] : [],
      critical: Boolean(definition.critical),
      register: definition.register || (() => {}),
      initialize: definition.initialize || (() => {})
    });
    status.set(id, { state: 'defined', error: null, stage: null });
    return kernel;
  };

  kernel.recordModuleFailure = (id, error, stage = 'load') => {
    const normalized = error instanceof Error ? error : new Error(String(error || 'Неизвестная ошибка'));
    status.set(id, { state: 'failed', error: normalized.message, stage });
    errors.push({ id, stage, message: normalized.message, stack: normalized.stack || '' });
    return kernel;
  };

  kernel.resolveModules = () => {
    const result = [];
    const visiting = new Set();
    const visited = new Set();

    const visit = id => {
      if (visited.has(id) || !definitions.has(id)) return;
      if (visiting.has(id)) {
        throw new Error('Обнаружена циклическая зависимость модулей: ' + [...visiting, id].join(' → '));
      }
      const module = definitions.get(id);
      visiting.add(id);
      module.requires.forEach(visit);
      visiting.delete(id);
      visited.add(id);
      result.push(module);
    };

    definitions.forEach((_, id) => visit(id));
    return result;
  };

  const missingDependencies = module => module.requires.filter(id => {
    const dependency = status.get(id);
    return !dependency || dependency.state === 'failed' || dependency.state === 'skipped';
  });

  const skip = (module, reason, stage) => {
    status.set(module.id, { state: 'skipped', error: reason, stage });
    errors.push({ id: module.id, stage, message: reason, stack: '' });
  };

  kernel.start = () => {
    if (startPromise) return startPromise;
    if (phase !== 'created') return Promise.reject(new Error('Ядро не может быть запущено из состояния: ' + phase));

    startPromise = (async () => {
      try {
        order = kernel.resolveModules();
        phase = 'registering';

        for (const module of order) {
          const missing = missingDependencies(module);
          if (missing.length) {
            skip(module, 'Не загружены обязательные зависимости: ' + missing.join(', '), 'register');
            if (module.critical) throw new Error('Критический модуль ' + module.id + ' не может запуститься');
            continue;
          }
          if (status.get(module.id)?.state === 'failed') continue;

          try {
            await module.register(kernel);
            status.set(module.id, { state: 'registered', error: null, stage: null });
          } catch (error) {
            kernel.recordModuleFailure(module.id, error, 'register');
            if (module.critical) throw error;
          }
        }

        phase = 'initializing';
        for (const module of order) {
          const current = status.get(module.id);
          if (current?.state === 'failed' || current?.state === 'skipped') continue;
          const missing = missingDependencies(module);
          if (missing.length) {
            skip(module, 'Не инициализированы обязательные зависимости: ' + missing.join(', '), 'initialize');
            if (module.critical) throw new Error('Критический модуль ' + module.id + ' не может инициализироваться');
            continue;
          }

          try {
            await module.initialize(kernel);
            status.set(module.id, { state: 'ready', error: null, stage: null });
          } catch (error) {
            kernel.recordModuleFailure(module.id, error, 'initialize');
            if (module.critical) throw error;
          }
        }

        phase = 'ready';
        return kernel;
      } catch (error) {
        phase = 'failed';
        throw error;
      }
    })();

    return startPromise;
  };

  kernel.getModuleOrder = () => order.map(module => module.id);
  kernel.getModuleStatus = id => ({ ...(status.get(id) || { state: 'missing', error: 'Модуль не зарегистрирован', stage: 'load' }) });
  kernel.getModuleReport = () => [...status.entries()].map(([id, value]) => ({ id, ...value }));
  kernel.getErrors = () => [...errors];
  kernel.getHealthyModules = () => [...status.entries()].filter(([, value]) => value.state === 'ready').map(([id]) => id);

  return kernel;
}
