import { useState } from 'react'
import type { Feed, Folder } from '../types'

interface ManageFeedsDialogProps {
  feeds: Feed[]
  folders: Folder[]
  /** Called with the chosen feed. The caller confirms and deletes; the dialog stays open. */
  onUnsubscribe: (feed: Feed) => void
  onClose: () => void
}

// The server stores Throwable.toString(), which starts with the exception's qualified class name.
const EXCEPTION_CLASS = /^(?:[\w$]+\.)+[\w$]+:\s*/

// "since", not "in a row": a 304 Not Modified resets neither errorCount nor lastSuccessfulPollAt.
function failureSummary(feed: Feed): string {
  const polls = feed.errorCount === 1 ? '1 failed poll' : `${feed.errorCount} failed polls`
  if (!feed.lastSuccessfulPollAt) return `${polls}, never fetched`
  const date = new Date(feed.lastSuccessfulPollAt).toLocaleDateString(undefined, { dateStyle: 'medium' })
  return `${polls} since ${date}`
}

/** Every feed, whatever the "hide read feeds" setting says, with the failing ones first. */
export function ManageFeedsDialog({ feeds, folders, onUnsubscribe, onClose }: ManageFeedsDialogProps) {
  const [search, setSearch] = useState('')

  const query = search.trim().toLowerCase()
  const shown = feeds
    .filter((f) => f.title.toLowerCase().includes(query) || f.url.toLowerCase().includes(query))
    .sort((a, b) => b.errorCount - a.errorCount || a.title.localeCompare(b.title))
  const folderName = (id: number | null) => folders.find((f) => f.id === id)?.name

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div className="dialog manage-feeds" onClick={(e) => e.stopPropagation()}>
        <h2>Manage feeds</h2>
        <input
          className="dialog-input"
          type="search"
          aria-label="Search feeds"
          placeholder="Search by title or address"
          value={search}
          autoFocus
          onChange={(e) => setSearch(e.target.value)}
        />
        {shown.length === 0 ? (
          <p className="manage-feeds-empty">
            {feeds.length === 0 ? 'You have no feeds.' : 'No feeds match your search.'}
          </p>
        ) : (
          <ul className="manage-feeds-list">
            {shown.map((feed) => (
              <li key={feed.id} className="manage-feed">
                <div className="manage-feed-text">
                  <div className="manage-feed-title">{feed.title}</div>
                  <div className="manage-feed-meta" title={feed.url}>
                    {[folderName(feed.folderId), feed.url].filter(Boolean).join(' · ')}
                  </div>
                  {feed.errorCount > 0 && (
                    <div className="manage-feed-error">
                      <div>{failureSummary(feed)}</div>
                      {feed.lastError && <div>{feed.lastError.replace(EXCEPTION_CLASS, '')}</div>}
                    </div>
                  )}
                </div>
                <button
                  className="btn-secondary"
                  aria-label={`Unsubscribe from ${feed.title}`}
                  onClick={() => onUnsubscribe(feed)}
                >
                  Unsubscribe
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="dialog-actions">
          <button className="btn-secondary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  )
}
