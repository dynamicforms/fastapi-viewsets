// The generator configuration of the demo backend; CI checks that generated/ is up to date.
import { defineCodegenConfig, eventsPlugin, lookupPlugin } from '@dynamicforms/fastapi-viewsets/codegen';

export default defineCodegenConfig({
  schema: { command: 'uv run --frozen fastapi-viewsets openapi dump --app demo.backend.main:app', cwd: '../..' },
  out: 'generated',
  viewsets: {
    MusicTrack: { out: 'music-track.gen.ts', transport: 'rest' },
    MusicTrackDb: { out: 'music-track-db.gen.ts', transport: 'muxws' },
  },
  recordClasses: { MusicTrack: { import: './music-track', name: 'MusicTrack' } },
  plugins: [eventsPlugin(), lookupPlugin()],
  unlisted: 'generic',
});
