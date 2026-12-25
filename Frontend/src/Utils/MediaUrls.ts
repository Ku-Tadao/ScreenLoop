import type { Content, ContentType } from '../Models/types';

const MEDIA_API = 'http://localhost:2222/api';

// Folder names the backend uses inside the cache folder (Backend/Shared/FolderNames.cs).
const CACHE_FOLDERS: Record<ContentType, string> = {
  Session: 'Full Sessions',
  Buffer: 'Replay Buffers',
  Clip: 'Clips',
  Highlight: 'Highlights',
};

type MediaItem = Pick<Content, 'type' | 'fileName'>;

const contentUrl = (path: string, type: ContentType) =>
  `${MEDIA_API}/content?input=${encodeURIComponent(path)}&type=${type.toLowerCase()}`;

export const videoUrl = ({ filePath, type }: Pick<Content, 'filePath' | 'type'>) =>
  contentUrl(filePath, type);

export const waveformUrl = (cacheFolder: string, { type, fileName }: MediaItem) =>
  contentUrl(`${cacheFolder}/waveforms/${CACHE_FOLDERS[type]}/${fileName}.peaks.json`, type);

export const thumbnailUrl = (cacheFolder: string, { type, fileName }: MediaItem) =>
  `${MEDIA_API}/thumbnail?input=${encodeURIComponent(`${cacheFolder}/thumbnails/${CACHE_FOLDERS[type]}/${fileName}.jpeg`)}`;

/** A frame taken from the video itself at the given second. */
export const frameUrl = (videoPath: string, seconds: number) =>
  `${MEDIA_API}/thumbnail?input=${encodeURIComponent(videoPath)}&time=${seconds}`;
