// Face recognition in the browser (face-api, models in public/faceapi). A face
// becomes 128 numbers (a "descriptor"); only those numbers go to Ruby's server,
// never the picture. Loaded only when PRESENCE is switched on.
let api: any = null;
let loading: Promise<any> | null = null;

async function load() {
  if (api) return api;
  loading ??= (async () => {
    const faceapi: any = await import("@vladmandic/face-api");
    await faceapi.tf.setBackend("webgl").catch(() => faceapi.tf.setBackend("cpu"));
    await faceapi.tf.ready();
    await Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri("/faceapi"),
      faceapi.nets.faceLandmark68TinyNet.loadFromUri("/faceapi"),
      faceapi.nets.faceRecognitionNet.loadFromUri("/faceapi"),
    ]);
    api = faceapi;
    return api;
  })();
  return loading;
}

// The biggest face in view, as 128 numbers, or null when nobody is there.
export async function describe(video: HTMLVideoElement): Promise<number[] | null> {
  const f = await load();
  const r = await f.detectSingleFace(video, new f.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 })).withFaceLandmarks(true).withFaceDescriptor();
  return r ? Array.from(r.descriptor as Float32Array) : null;
}
