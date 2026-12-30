import { Play } from 'lucide-react';
import ContentPage from '../Components/ContentPage';
import { useAppState } from '../Context/AppStateContext';
import { ContentCardSkeleton } from '../Components/ContentCard';
import type { ContentType } from '../Models/types';

const SESSION_TYPES: ContentType[] = ['Session'];

export default function Sessions() {
  const { recording } = useAppState();

  return (
    <ContentPage
      contentTypes={SESSION_TYPES}
      sectionId="sessions"
      title="Sessions"
      emptyHint="Videos you import and older full recordings appear here."
      Icon={Play}
      progressCard={
        recording?.endTime != null && <ContentCardSkeleton label="Finishing recording" />
      }
    />
  );
}
