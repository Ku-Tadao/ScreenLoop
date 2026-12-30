import { Clapperboard } from 'lucide-react';
import { useState } from 'react';
import { useClipping } from '../Context/ClippingContext';
import ContentPage from '../Components/ContentPage';
import { ContentCardSkeleton } from '../Components/ContentCard';
import { useSettings } from '../Context/SettingsContext';
import { KeybindAction, type ContentType } from '../Models/types';
import { shortcutFor } from '../Utils/KeyNames';

const CLIP_TYPES: ContentType[] = ['Clip', 'Buffer'];

// Kept outside the page, like its scroll position, so leaving the editor returns to the same list.
let lastFavoriteFilter: 'all' | 'favorites' = 'all';

export default function Clips() {
  const { clippingProgress } = useClipping();
  const [favoriteFilter, setFavoriteFilter] = useState(lastFavoriteFilter);
  const saveKeys = shortcutFor(useSettings(), KeybindAction.SaveReplayBuffer);

  return (
    <ContentPage
      contentTypes={CLIP_TYPES}
      sectionId="clips"
      title="Clips"
      emptyHint={
        saveKeys
          ? `Press ${saveKeys} while recording to save a replay. It appears here.`
          : 'Replays you save and clips you cut from a session appear here.'
      }
      Icon={Clapperboard}
      progressCard={
        // A failed clip stays in the list for a moment so the sidebar can show the error.
        Object.values(clippingProgress).some(({ progress }) => progress >= 0) && (
          <ContentCardSkeleton label="Creating clip" />
        )
      }
      favoriteFilter={favoriteFilter}
      onFavoriteFilterChange={(filter) => {
        lastFavoriteFilter = filter;
        setFavoriteFilter(filter);
      }}
    />
  );
}
