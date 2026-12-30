import { useContext, useEffect, useState } from 'react';
import { gt, valid } from 'semver';
import Markdown from 'markdown-to-jsx';
import { X } from 'lucide-react';
import { GithubIcon } from './icons/BrandIcons';
import { ReleaseNotesContext } from '../App';
import { sendMessageToBackend } from '../Utils/MessageUtils';
import Button from './Button';

// Scoped styles for markdown content that cannot be expressed as overrides
const contentStyles = `
  .release-content {
    color: var(--color-screen-muted);
    font-size: 0.85rem;
    line-height: 1.5;
  }
  .release-content ul {
    list-style: none !important;
    padding-left: 0 !important;
    margin-bottom: 0.5rem !important;
  }
  .release-content ul li {
    position: relative;
    padding-left: 1rem;
    margin-bottom: 0.25rem;
    display: list-item;
  }
  .release-content ul li::before {
    content: '';
    position: absolute;
    left: 4px;
    top: calc(0.75em - 2px);
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background-color: var(--color-primary);
    opacity: 0.9;
  }
  .release-content ul ul {
    margin-top: 0.5rem !important;
    margin-bottom: 0.25rem !important;
  }
  .release-content ul ul li::before {
    background-color: var(--color-base-400);
  }
  .release-content ol {
    list-style: decimal !important;
    padding-left: 1.5rem !important;
    margin-bottom: 1rem !important;
  }
  .release-content ol li {
    display: list-item;
    margin-bottom: 0.5rem !important;
  }
  .release-content ol li::marker {
    color: var(--color-primary) !important;
    font-weight: 600;
  }
  .release-content img {
    border-radius: 0.5rem;
    max-width: 100%;
    margin-top: 1rem;
    margin-bottom: 1.5rem;
    border: 1px solid var(--color-base-400);
  }
  .release-content hr {
    border: none;
    border-top: 1px solid var(--color-base-400);
    margin: 1.25rem 0;
    opacity: 0.55;
  }
  .release-content table {
    width: 100%;
    margin: 1rem 0;
    border-collapse: collapse;
    font-size: 0.875rem;
  }
  .release-content th,
  .release-content td {
    padding: 0.5rem 0.75rem;
    border: 1px solid var(--color-base-400);
    text-align: left;
  }
  .release-content th {
    background-color: rgba(255, 255, 255, 0.04);
    color: var(--color-base-content);
    font-weight: 600;
  }
  .release-content strong,
  .release-content b {
    color: var(--color-base-content);
    font-weight: 600;
  }
  .release-content > *:first-child {
    margin-top: 0;
  }
  .release-content > *:last-child {
    margin-bottom: 0;
  }
`;

interface ReleaseNotesModalProps {
  onClose: () => void;
  filterVersion: string | null;
}

const GITHUB_REPO_URL = 'https://github.com/Ku-Tadao/ScreenLoop';

function linkifyIssueReferences(text: string): string {
  return text.replace(/(?<!\[)#(\d+)/g, `[#$1](${GITHUB_REPO_URL}/issues/$1)`);
}

function decodeBase64(base64: string): string {
  try {
    return decodeURIComponent(escape(atob(base64)));
  } catch {
    return 'Error decoding content';
  }
}

function formatAbsoluteDate(isoDate: string): string {
  try {
    return new Date(isoDate).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return isoDate;
  }
}

function getReleaseChannel(version: string): string | null {
  if (version.includes('-beta')) return 'Beta';
  if (version.includes('-rc')) return 'RC';
  return null;
}

const markdownOverrides = {
  p: (props: any) => <p className="mb-2 leading-snug" {...props} />,
  h1: (props: any) => <h1 className="text-lg font-bold mt-4 mb-2 text-base-content" {...props} />,
  h2: (props: any) => (
    <h2
      className="text-base font-bold mt-3 mb-2 text-base-content pb-1 border-b border-base-400/60"
      {...props}
    />
  ),
  h3: (props: any) => (
    <h3 className="text-sm font-semibold mt-3 mb-1.5 text-base-content" {...props} />
  ),
  h4: (props: any) => (
    <h4
      className="text-xs font-semibold mt-2 mb-1 text-base-content uppercase tracking-wide"
      {...props}
    />
  ),
  a: (props: any) => {
    const { href, children } = props;
    return (
      <a
        href={href}
        className="text-primary underline decoration-primary/30 underline-offset-2 hover:decoration-primary cursor-pointer transition-colors"
        onClick={(e) => {
          e.preventDefault();
          if (href) {
            sendMessageToBackend('OpenInBrowser', { Url: href });
          }
        }}
      >
        {children}
      </a>
    );
  },
  strong: (props: any) => <strong className="text-base-content font-semibold" {...props} />,
  em: (props: any) => <em className="text-base-content" {...props} />,
  code: (props: any) => (
    <code
      className="bg-base-200 px-1.5 py-0.5 rounded text-[0.85em] text-primary border border-base-400/40"
      {...props}
    />
  ),
  pre: (props: any) => (
    <pre
      className="bg-base-200/80 border border-base-400/40 p-3 rounded-lg mb-4 overflow-x-auto text-sm"
      {...props}
    />
  ),
  blockquote: (props: any) => (
    <blockquote
      className="border-l-4 border-primary/60 pl-4 italic my-4 text-screen-muted bg-white/[0.02] py-2 rounded-r-md"
      {...props}
    />
  ),
  table: (props: any) => (
    <div className="overflow-x-auto my-4">
      <table {...props} />
    </div>
  ),
};

function ReleaseSkeleton() {
  return (
    <div className="space-y-8 animate-pulse">
      {Array.from({ length: 2 }).map((_, i) => (
        <div key={i}>
          <div className="flex items-center gap-2 mb-4">
            <div className="h-6 w-16 rounded-md bg-white/5" />
            <div className="h-6 w-14 rounded-md bg-white/5" />
            <div className="h-4 w-28 rounded bg-white/5 ml-auto" />
          </div>
          <div className="space-y-2.5">
            <div className="h-4 rounded bg-white/5 w-11/12" />
            <div className="h-4 rounded bg-white/5 w-9/12" />
            <div className="h-4 rounded bg-white/5 w-10/12" />
            <div className="h-4 rounded bg-white/5 w-7/12" />
          </div>
        </div>
      ))}
    </div>
  );
}

export default function ReleaseNotesModal({ onClose, filterVersion }: ReleaseNotesModalProps) {
  const [isLoading, setIsLoading] = useState(true);
  const { releaseNotes } = useContext(ReleaseNotesContext);

  useEffect(() => {
    if (releaseNotes.length > 0) {
      setIsLoading(false);
    } else {
      const timer = setTimeout(() => setIsLoading(false), 2000);
      return () => clearTimeout(timer);
    }
  }, [releaseNotes]);

  const validFilterVersion = filterVersion ? valid(filterVersion, { loose: true }) : null;
  const filteredNotes = validFilterVersion
    ? releaseNotes.filter((note) => {
        const noteVersion = valid(note.version, { loose: true });
        return noteVersion ? gt(noteVersion, validFilterVersion) : false;
      })
    : releaseNotes;

  // Without any notes there is nothing to tell whether a newer version exists.
  const isUpToDate = validFilterVersion !== null && releaseNotes.length > 0;

  const handleOpenGithubReleases = () => {
    sendMessageToBackend('OpenInBrowser', {
      Url: `${GITHUB_REPO_URL}/releases`,
    });
  };

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: contentStyles }} />

      {/* Header */}
      <div className="modal-header sticky -top-7 z-10 -mx-7 -mt-7 flex items-start justify-between gap-4 border-b bg-screen-surface px-7 pb-4 pt-7">
        <div className="min-w-0">
          <h2 id="modal-title">What's New</h2>
          <p className="text-sm text-screen-muted mt-0.5">
            {validFilterVersion
              ? `Updates since v${validFilterVersion}`
              : 'Recent ScreenLoop releases'}
          </p>
        </div>
        <Button variant="ghost" icon size="sm" onClick={onClose} aria-label="Close">
          <X size={18} />
        </Button>
      </div>

      {/* Body */}
      <div className="pt-5 space-y-8">
        {isLoading ? (
          <ReleaseSkeleton />
        ) : filteredNotes.length === 0 ? (
          <div className="py-14 text-center">
            <h3 className="font-semibold">
              {isUpToDate ? 'No newer releases' : 'No release notes available'}
            </h3>
            <p className="mt-1 text-sm text-screen-muted">
              {isUpToDate
                ? 'This is the latest version of ScreenLoop.'
                : 'ScreenLoop could not load them from GitHub.'}
            </p>
          </div>
        ) : (
          filteredNotes.map((note, index) => {
            const channel = getReleaseChannel(note.version);
            const isLatest = index === 0;
            const absolute = formatAbsoluteDate(note.releaseDate);
            return (
              <article key={note.version} className="relative">
                {/* Version header */}
                <div className="mb-3 flex flex-wrap items-baseline gap-2">
                  <h3 className="text-base font-semibold">v{note.version}</h3>
                  {isLatest && <span className="text-xs text-primary">Latest</span>}
                  {channel && <span className="text-xs text-warning">{channel}</span>}
                  <span className="ml-auto text-xs text-screen-muted">{absolute}</span>
                </div>

                {/* Content */}
                <div className="release-content">
                  <Markdown options={{ overrides: markdownOverrides }}>
                    {linkifyIssueReferences(decodeBase64(note.base64Markdown))}
                  </Markdown>
                </div>

                {/* Divider */}
                {index < filteredNotes.length - 1 && <hr className="mt-8 border-base-400" />}
              </article>
            );
          })
        )}
      </div>

      {/* Footer */}
      {!isLoading && (
        <div className="mt-6 pt-4 border-t border-base-400 flex items-center justify-between gap-3">
          <span className="text-xs text-screen-muted">
            {filteredNotes.length > 0 &&
              `Showing ${filteredNotes.length} release${filteredNotes.length === 1 ? '' : 's'}`}
          </span>
          <Button variant="primary" size="sm" onClick={handleOpenGithubReleases}>
            <GithubIcon size={14} />
            View on GitHub
          </Button>
        </div>
      )}
    </>
  );
}
