const WASM_BASE64 = "AGFzbQEAAAABEQNgA39/fwF/YAF/AX9gAX8AAwQDAAECBQMBABEHIAMGbWVtb3J5AgAJZ2V0X2NvbG9yAAEHcGFsZXR0ZQACCscHA+kDAQJ/QeQAIAAgAEGY/QNqIABB6AJJGyIAIABB//8DcUE8biIAQTxsa0HkAGxB/P8DcUE8biIDIAFsQf//A3FB5ABuayACbEH//wNxQeQAbiEEQeQAQeQAIANrIAFsQf//A3FB5ABuayACbEH//wNxQeQAbiEDIAJB5AAgAWtsQf//A3FB5ABuIQECQAJAAkACQAJAAkAgAA4FAQIDBAUACyABQf8BbEH//wNxQeQAbkEIdCACQf8BbEH//wNxQeQAbkEQdHIgBEH/AWxB//8DcUHkAG5yDwsgA0H/AWxB//8DcUHkAG5BCHQgAkH/AWxB//8DcUHkAG5BEHQgAUH/AWxB//8DcUHkAG5ycg8LIAJB/wFsQf//A3FB5ABuQQh0IAFB/wFsQf//A3FB5ABuciAEQf8BbEH//wNxQeQAbkEQdHIPCyABQf8BbEH//wNxQeQAbkEQdCACQf8BbEH//wNxQeQAbkEIdHIgA0H/AWxB//8DcUHkAG5yDwsgBEH/AWxB//8DcUHkAG5BCHQgAUH/AWxB//8DcUHkAG5BEHQgAkH/AWxB//8DcUHkAG5ycg8LIAFB/wFsQf//A3FB5ABuQQh0IAJB/wFsQf//A3FB5ABuciADQf8BbEH//wNxQeQAbkEQdHILEQAgAEEHcUECdCgCgIDAgAALxwMBBn8gAEH/AXEiASAAQQh2Qf8BcSICIABBEHZB/wFxIgAgAiAASxsiAyABIANLGyIDIAEgAiAAIAIgAEkbIgQgASAESRsiBWshBEEAIQYCQCADIAVGDQACQCADIABGDQACQCADIAJGDQAgACACa0E8bMEgBG1B8AFqIQYMAgsgASAAa0E8bMEgBG1B+ABqIQYMAQsgAiABa0E8bMEgBG0hBgsCQAJAIANFDQAgBsFB6AJvIQYgBEHkAGzBIANtIgPBQRdMDQAgBkHoAmohACADQf//A3EhAgwBCyACQQVsIAFBB2xqIABBA2xqIQBBMCECC0EAIABB//8DcUHoAnAiACACQTAgAkEwSxsiAkHYACACQdgASRsiAkHgABCAgICAADYCgIDAgABBACAAIAJBKhCAgICAADYChIDAgABBACAAQbQBakEcQd0AEICAgIAANgKIgMCAAEEAIABBKmpBOkHYABCAgICAADYCjIDAgABBACAAQQhBDxCAgICAADYCkIDAgABBACAAQQxBGBCAgICAADYClIDAgABBACAAQQxB4AAQgICAgAA2ApiAwIAAQQAgACACQQoQgICAgAA2ApyAwIAACwBWBG5hbWUAExJ0aGVtZS1wYWxldHRlLndhc20BOgMAI19STnZjczh6YmR5V05mRnR3XzExbWQzX3BhbGV0dGUzaHN2AQlnZXRfY29sb3ICB3BhbGV0dGUAPQlwcm9kdWNlcnMBDHByb2Nlc3NlZC1ieQEFcnVzdGMdMS45OS4wIChiOTQwMDg0ZDcgMjAyNi0wOS0yOCkAlAEPdGFyZ2V0X2ZlYXR1cmVzCCsLYnVsay1tZW1vcnkrD2J1bGstbWVtb3J5LW9wdCsWY2FsbC1pbmRpcmVjdC1vdmVybG9uZysKbXVsdGl2YWx1ZSsPbXV0YWJsZS1nbG9iYWxzKxNub250cmFwcGluZy1mcHRvaW50Kw9yZWZlcmVuY2UtdHlwZXMrCHNpZ24tZXh0";

let instancePromise;

function getBytes() {
  const binary = atob(WASM_BASE64);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

/**
 * @experimental
 * Instantiate the embedded palette WASM and return its exported color generator.
 * Example: const palette = await createWasmPalette(); palette.generate(0x6750a4).
 */
export async function createWasmPalette() {
  if (!instancePromise) {
    instancePromise = WebAssembly.instantiate(getBytes()).then(({ instance }) => ({
      generate(seed) {
        const color = Number(seed) >>> 0;
        instance.exports.palette(color);
        return Array.from({ length: 8 }, (_, index) =>
          "#" + Number(instance.exports.get_color(index)).toString(16).padStart(6, "0")
        );
      }
    })).catch(error => {
      instancePromise = null;
      throw new Error("MD3 palette WASM could not be instantiated: " + error.message);
    });
  }
  return instancePromise;
}
