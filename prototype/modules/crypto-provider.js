const K = new Uint32Array([
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
]);
const rotr = (x,n) => (x >>> n) | (x << (32-n));
function sha256(input) {
  const src = input instanceof Uint8Array ? input : new Uint8Array(input);
  const bitLength = src.length * 8;
  const size = Math.ceil((src.length + 9) / 64) * 64;
  const data = new Uint8Array(size); data.set(src); data[src.length] = 0x80;
  const dv = new DataView(data.buffer);
  dv.setUint32(size - 8, Math.floor(bitLength / 0x100000000), false);
  dv.setUint32(size - 4, bitLength >>> 0, false);
  const h = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let off=0; off<size; off+=64) {
    for(let i=0;i<16;i++) w[i]=dv.getUint32(off+i*4,false);
    for(let i=16;i<64;i++){const a=w[i-15],b=w[i-2];w[i]=(w[i-16]+(rotr(a,7)^rotr(a,18)^(a>>>3))+w[i-7]+(rotr(b,17)^rotr(b,19)^(b>>>10)))>>>0;}
    let [a,b,c,d,e,f,g,hh]=h;
    for(let i=0;i<64;i++){const t1=(hh+(rotr(e,6)^rotr(e,11)^rotr(e,25))+((e&f)^(~e&g))+K[i]+w[i])>>>0;const t2=((rotr(a,2)^rotr(a,13)^rotr(a,22))+((a&b)^(a&c)^(b&c)))>>>0;hh=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0;}
    h[0]=(h[0]+a)>>>0;h[1]=(h[1]+b)>>>0;h[2]=(h[2]+c)>>>0;h[3]=(h[3]+d)>>>0;h[4]=(h[4]+e)>>>0;h[5]=(h[5]+f)>>>0;h[6]=(h[6]+g)>>>0;h[7]=(h[7]+hh)>>>0;
  }
  const out=new Uint8Array(32),od=new DataView(out.buffer);for(let i=0;i<8;i++)od.setUint32(i*4,h[i],false);return out;
}
function hmac(key, message) {
  let k=key instanceof Uint8Array?key:new Uint8Array(key);const m=message instanceof Uint8Array?message:new Uint8Array(message);
  if(k.length>64)k=sha256(k);const block=new Uint8Array(64);block.set(k);
  const inner=new Uint8Array(64+m.length),outer=new Uint8Array(96);
  for(let i=0;i<64;i++){inner[i]=block[i]^0x36;outer[i]=block[i]^0x5c;}
  inner.set(m,64);outer.set(sha256(inner),64);return sha256(outer);
}
function equal(a,b){if(a.length!==b.length)return false;let d=0;for(let i=0;i<a.length;i++)d|=a[i]^b[i];return d===0;}
function asBytes(value){if(value instanceof Uint8Array)return value;if(value instanceof ArrayBuffer)return new Uint8Array(value);if(ArrayBuffer.isView(value))return new Uint8Array(value.buffer,value.byteOffset,value.byteLength);return new Uint8Array(value);}
export function createCryptoProvider(nativeCrypto=globalThis.crypto) {
  if(typeof nativeCrypto?.getRandomValues!=="function") throw new Error("A cryptographically secure random source is unavailable; HTTP mode cannot safely initialize.");
  const nativeSubtle = nativeCrypto?.subtle;
  const fallbackSubtle = {
    async digest(algorithm,data){if(String(typeof algorithm==="string"?algorithm:algorithm.name).toUpperCase()!=="SHA-256")throw new Error("Fallback supports SHA-256 only");return sha256(asBytes(data)).buffer;},
    async generateKey(algorithm,extractable,keyUsages){if(String(algorithm.name).toUpperCase()!=="HMAC"||String(algorithm.hash?.name||algorithm.hash).toUpperCase()!=="SHA-256")throw new Error("Fallback supports HMAC-SHA-256 keys only");const raw=new Uint8Array(32);nativeCrypto.getRandomValues(raw);return {type:"secret",algorithm:{name:"HMAC",hash:{name:"SHA-256"},length:256},usages:[...keyUsages],raw};},
    async sign(algorithm,key,data){if(String(typeof algorithm==="string"?algorithm:algorithm.name).toUpperCase()!=="HMAC"||!key?.raw)throw new Error("Unsupported fallback signing operation");return hmac(key.raw,asBytes(data)).buffer;},
    async verify(algorithm,key,signature,data){
      const name=String(typeof algorithm==="string"?algorithm:algorithm.name).toUpperCase();
      if(name==="HMAC"&&key?.raw)return equal(hmac(key.raw,asBytes(data)),asBytes(signature));
      if(name==="ED25519"&&key?.raw){const nacl=globalThis.nacl;if(!nacl?.sign?.detached?.verify)throw new Error("Ed25519 fallback is not loaded");return nacl.sign.detached.verify(asBytes(data),asBytes(signature),key.raw);}
      throw new Error("Unsupported fallback verification operation");
    },
    async importKey(format,keyData,algorithm,extractable,keyUsages){
      if(String(algorithm.name).toUpperCase()!=="ED25519"||format!=="spki")throw new Error("Fallback supports Ed25519 SPKI public keys only");
      const der=asBytes(keyData);const prefix=[0x30,0x2a,0x30,0x05,0x06,0x03,0x2b,0x65,0x70,0x03,0x21,0x00];
      if(der.length!==44||!prefix.every((v,i)=>der[i]===v))throw new Error("Invalid Ed25519 SPKI key");
      return {type:"public",algorithm:{name:"Ed25519"},usages:[...keyUsages],raw:der.slice(12)};
    }
  };
  const subtle = Object.freeze({
    async digest(algorithm,data) {
      if(typeof nativeSubtle?.digest === "function") return nativeSubtle.digest(algorithm, data);
      return fallbackSubtle.digest(algorithm, data);
    },
    async generateKey(algorithm,extractable,keyUsages) {
      // IndexedDB persistence requires a genuine, non-extractable native CryptoKey.
      if(typeof nativeSubtle?.generateKey === "function") {
        return nativeSubtle.generateKey(algorithm, extractable, keyUsages);
      }
      return fallbackSubtle.generateKey(algorithm, extractable, keyUsages);
    },
    async sign(algorithm,key,data) {
      if(typeof nativeSubtle?.sign === "function" && !key?.raw) return nativeSubtle.sign(algorithm, key, data);
      return fallbackSubtle.sign(algorithm, key, data);
    },
    async verify(algorithm,key,signature,data) {
      if(typeof nativeSubtle?.verify === "function" && !key?.raw) {
        return nativeSubtle.verify(algorithm, key, signature, data);
      }
      return fallbackSubtle.verify(algorithm, key, signature, data);
    },
    async importKey(format,keyData,algorithm,extractable,keyUsages) {
      if(typeof nativeSubtle?.importKey === "function") {
        try { return await nativeSubtle.importKey(format, keyData, algorithm, extractable, keyUsages); }
        catch (error) {
          if(String(algorithm?.name).toUpperCase() !== "ED25519" || format !== "spki") throw error;
          return fallbackSubtle.importKey(format, keyData, algorithm, extractable, keyUsages);
        }
      }
      return fallbackSubtle.importKey(format, keyData, algorithm, extractable, keyUsages);
    }
  });
  return Object.freeze({
    subtle,
    getRandomValues(array){return nativeCrypto.getRandomValues(array);},
    randomUUID(){if(typeof nativeCrypto.randomUUID==="function")return nativeCrypto.randomUUID();const b=new Uint8Array(16);nativeCrypto.getRandomValues(b);b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;const h=[...b].map(x=>x.toString(16).padStart(2,"0")).join("");return h.slice(0,8)+"-"+h.slice(8,12)+"-"+h.slice(12,16)+"-"+h.slice(16,20)+"-"+h.slice(20);}
  });
}
