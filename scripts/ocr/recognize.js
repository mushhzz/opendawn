// Executed by /usr/bin/osascript -l JavaScript. Use only Foundation and
// Vision. The page arrives as a raster on stdin, never as source or a path.
ObjC.import('Foundation')
ObjC.import('Vision')

function run() {
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
  const request = $.VNRecognizeTextRequest.alloc.init
  request.recognitionLevel = $.VNRequestTextRecognitionLevelAccurate
  if (request.respondsToSelector('setAutomaticallyDetectsLanguage:')) request.automaticallyDetectsLanguage = true
  const handler = $.VNImageRequestHandler.alloc.initWithDataOptions(data, {})
  if (!handler.performRequestsError($.NSArray.arrayWithObject(request), Ref())) throw Error('Recognition failed')
  const results = request.results
  if (results.count > 2000) return JSON.stringify({ tooLarge: true })
  const lines = []
  for (let i = 0; i < results.count; i++) {
    const observation = results.objectAtIndex(i)
    const candidate = observation.topCandidates(1).firstObject
    const box = observation.boundingBox
    lines.push({
      text: ObjC.unwrap(candidate.string),
      x: box.origin.x,
      y: box.origin.y,
      height: box.size.height,
      confidence: candidate.confidence,
    })
  }
  return JSON.stringify(lines)
}
