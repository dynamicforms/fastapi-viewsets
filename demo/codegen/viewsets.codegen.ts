// The generator configuration of the demo backend's OpenAPI document; CI checks that openapi.json and generated/
// are up to date.
import { defineCodegenConfig, eventsPlugin, lookupPlugin } from '@dynamicforms/fastapi-viewsets/codegen';

export default defineCodegenConfig({
  schema: 'openapi.json',
  out: 'generated',
  viewsets: {
    MusicTrack: { out: 'music-track.gen.ts', transport: 'rest' },
    MusicTrackDb: { out: 'music-track-db.gen.ts', transport: 'muxws' },
  },
  recordClasses: { MusicTrack: { import: './music-track', name: 'MusicTrack' } },
  plugins: [eventsPlugin(), lookupPlugin()],
  unlisted: 'generic',
});
