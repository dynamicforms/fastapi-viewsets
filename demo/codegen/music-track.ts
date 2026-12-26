import { MusicTrackRecord } from './generated/records';

/** The application's record class of the `MusicTrack` schema: the generated clients answer its instances. */
export class MusicTrack extends MusicTrackRecord {
  get label(): string {
    return `${this.artist} – ${this.title} (${this.year})`;
  }
}
