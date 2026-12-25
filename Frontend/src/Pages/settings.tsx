import { useState, useEffect, useRef } from 'react';
import { useSettings, useSettingsUpdater } from '../Context/SettingsContext';
import { useUpdate } from '../Context/UpdateContext';
import VideoSettingsSection from '../Components/Settings/VideoSettingsSection';
import StorageSettingsSection from '../Components/Settings/StorageSettingsSection';
import ClipSettingsSection from '../Components/Settings/ClipSettingsSection';
import AudioDevicesSection from '../Components/Settings/AudioDevicesSection';
import KeybindingsSection from '../Components/Settings/KeybindingsSection';
import PreferencesSection from '../Components/Settings/PreferencesSection';
import MenuCustomizationSection from '../Components/Settings/MenuCustomizationSection';
import AdvancedSection from '../Components/Settings/AdvancedSection';

type SectionId = 'recording' | 'audio' | 'clips' | 'storage' | 'preferences' | 'advanced';

const NAV_ITEMS: { id: SectionId; label: string }[] = [
  { id: 'recording', label: 'Recording' },
  { id: 'audio', label: 'Audio' },
  { id: 'clips', label: 'Clip export' },
  { id: 'storage', label: 'Storage' },
  { id: 'preferences', label: 'Preferences' },
  { id: 'advanced', label: 'Updates & diagnostics' },
];

function SectionHeader({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <div id={id} className="settings-section-title">
      <h2 tabIndex={-1}>{children}</h2>
    </div>
  );
}

export default function Settings() {
  const { openReleaseNotesModal, checkForUpdates } = useUpdate();
  const settings = useSettings();
  const updateSettings = useSettingsUpdater();
  const [activeSection, setActiveSection] = useState<SectionId>('recording');

  const navRef = useRef<HTMLElement>(null);
  // The section picked in the nav stays marked while the page scrolls to it. A short section
  // near the end may never reach the top, so the scroll position alone cannot tell.
  const pickedRef = useRef(false);

  const scrollToSection = (id: SectionId) => {
    const title = document.getElementById(id);
    title?.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
    // The next Tab continues from the section instead of the nav.
    title?.querySelector('h2')?.focus({ preventScroll: true });
    pickedRef.current = true;
    setActiveSection(id);
  };

  // Scroll spy to track which section is currently visible
  useEffect(() => {
    const handleScroll = () => {
      if (pickedRef.current) return;
      const checkPoint = window.innerHeight / 2.3; // Check upper-third of viewport
      const passed = NAV_ITEMS.filter(({ id }) => {
        const title = document.getElementById(id);
        return title && title.getBoundingClientRect().top <= checkPoint;
      });
      setActiveSection((passed[passed.length - 1] ?? NAV_ITEMS[0]).id);
    };
    const release = () => {
      pickedRef.current = false;
    };
    const releaseEvents = ['wheel', 'pointerdown', 'keydown'] as const;

    window.addEventListener('scroll', handleScroll, true);
    releaseEvents.forEach((name) => window.addEventListener(name, release, true));
    handleScroll(); // Initial check

    return () => {
      window.removeEventListener('scroll', handleScroll, true);
      releaseEvents.forEach((name) => window.removeEventListener(name, release, true));
    };
  }, []);

  // Keep the marked tab in view when the nav itself scrolls in a narrow window.
  useEffect(() => {
    const nav = navRef.current;
    const tab = nav?.querySelector<HTMLElement>('[aria-current]');
    if (nav && tab) nav.scrollLeft = tab.offsetLeft - (nav.clientWidth - tab.offsetWidth) / 2;
  }, [activeSection]);

  return (
    <div className="settings-page min-h-full">
      <header className="settings-heading">
        <h1>Settings</h1>
        <p className="setting-help">
          Changes are saved automatically. Clip export has its own quality settings, separate from
          recording.
        </p>
      </header>

      {/* Sticky Jump Nav */}
      <nav ref={navRef} className="settings-nav" aria-label="Settings sections">
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => scrollToSection(item.id)}
            aria-current={activeSection === item.id ? 'location' : undefined}
          >
            {item.label}
          </button>
        ))}
      </nav>

      {/* Content */}
      <div className="settings-content">
        {/* RECORDING */}
        <SectionHeader id="recording">Recording</SectionHeader>
        <VideoSettingsSection settings={settings} updateSettings={updateSettings} />
        <KeybindingsSection settings={settings} updateSettings={updateSettings} />

        <SectionHeader id="audio">Audio</SectionHeader>
        <AudioDevicesSection settings={settings} updateSettings={updateSettings} />

        {/* CLIPS */}
        <SectionHeader id="clips">Clip export</SectionHeader>
        <ClipSettingsSection settings={settings} updateSettings={updateSettings} />

        {/* STORAGE */}
        <SectionHeader id="storage">Storage</SectionHeader>
        <StorageSettingsSection settings={settings} updateSettings={updateSettings} />

        {/* PREFERENCES */}
        <SectionHeader id="preferences">Preferences</SectionHeader>
        <PreferencesSection settings={settings} updateSettings={updateSettings} />
        <MenuCustomizationSection settings={settings} updateSettings={updateSettings} />

        {/* ADVANCED */}
        <SectionHeader id="advanced">Updates & diagnostics</SectionHeader>
        <AdvancedSection
          settings={settings}
          updateSettings={updateSettings}
          openReleaseNotesModal={openReleaseNotesModal}
          checkForUpdates={checkForUpdates}
        />
      </div>
    </div>
  );
}
