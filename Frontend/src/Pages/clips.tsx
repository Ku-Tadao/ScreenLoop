import { Clapperboard } from 'lucide-react';
import { useState } from 'react';
import { useClipping } from '../Context/ClippingContext';
import ContentPage from '../Components/ContentPage';
import { ContentCardSkeleton } from '../Components/ContentCard';
import type { ContentType } from '../Models/types';

const CLIP_TYPES: ContentType[] = ['Clip', 'Buffer'];

export default function Clips() {
  const { clippingProgress } = useClipping();
  const [favoriteFilter, setFavoriteFilter] = useState<'all' | 'favorites'>('all');

  return (
    <ContentPage
      contentTypes={CLIP_TYPES}
      sectionId="clips"
      title="Clips"
      emptyHint="Replays you save and clips you cut from a session appear here."
      Icon={Clapperboard}
      progressCard={
        // A failed clip stays in the list for a moment so the sidebar can show the error.
        Object.values(clippingProgress).some(({ progress }) => progress >= 0) && (
          <ContentCardSkeleton label="Creating clip" />
        )
      }
      favoriteFilter={favoriteFilter}
      onFavoriteFilterChange={setFavoriteFilter}
    />
  );
}
