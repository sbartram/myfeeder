import { render, screen, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { ManageFeedsDialog } from './ManageFeedsDialog'
import type { Feed, Folder } from '../types'

const feed = (over: Partial<Feed>): Feed => ({
  id: 1,
  url: 'https://example.com/feed',
  title: 'Example',
  description: null,
  siteUrl: null,
  feedType: 'RSS',
  pollIntervalMinutes: 15,
  lastPolledAt: null,
  lastSuccessfulPollAt: null,
  errorCount: 0,
  lastError: null,
  etag: null,
  lastModifiedHeader: null,
  createdAt: '2026-01-01T00:00:00Z',
  folderId: null,
  ...over,
})

const FEEDS = [
  feed({ id: 1, title: 'zebra news', url: 'https://zebra.test/rss' }),
  feed({ id: 2, title: 'Apple Blog', url: 'https://apple.test/rss', folderId: 7 }),
  feed({
    id: 3,
    title: 'Moved Feed',
    url: 'https://moved.test/rss',
    errorCount: 70,
    lastError: 'org.bartram.myfeeder.service.FeedFetchException: HTTP 404 fetching https://moved.test/rss',
    lastSuccessfulPollAt: '2026-11-17T17:43:30Z',
  }),
  feed({ id: 4, title: 'Never Worked', url: 'https://never.test/rss', errorCount: 1, lastError: 'Timed out' }),
]
const FOLDERS = [{ id: 7, name: 'Tech' }] as Folder[]

const renderDialog = (feeds = FEEDS) => {
  const onUnsubscribe = vi.fn()
  const onClose = vi.fn()
  render(<ManageFeedsDialog feeds={feeds} folders={FOLDERS} onUnsubscribe={onUnsubscribe} onClose={onClose} />)
  return { onUnsubscribe, onClose }
}

const titles = () => screen.getAllByRole('listitem').map((li) => li.querySelector('.manage-feed-title')!.textContent)
const row = (title: string) => screen.getByText(title).closest('li')!

describe('ManageFeedsDialog', () => {
  it('listsFailingFeedsFirstThenByTitle', () => {
    renderDialog()
    expect(titles()).toEqual(['Moved Feed', 'Never Worked', 'Apple Blog', 'zebra news'])
  })

  it('showsWhyAFeedIsFailingWithoutTheExceptionClass', () => {
    renderDialog()
    const moved = row('Moved Feed')
    expect(moved).toHaveTextContent(/70 failed polls since .*2026/)
    expect(moved).toHaveTextContent('HTTP 404 fetching https://moved.test/rss')
    expect(moved).not.toHaveTextContent('FeedFetchException')
  })

  it('usesTheSingularAndSaysWhenAFeedWasNeverFetched', () => {
    renderDialog()
    expect(row('Never Worked')).toHaveTextContent('1 failed poll, never fetched')
  })

  it('showsNoErrorOnAHealthyFeedAndNamesItsFolder', () => {
    renderDialog()
    expect(row('Apple Blog')).toHaveTextContent('Tech')
    expect(row('Apple Blog')).not.toHaveTextContent('failed')
  })

  it('searchMatchesTitleOrUrlIgnoringCase', () => {
    renderDialog()
    const search = screen.getByLabelText('Search feeds')
    fireEvent.change(search, { target: { value: ' APPLE ' } })
    expect(titles()).toEqual(['Apple Blog'])
    fireEvent.change(search, { target: { value: 'zebra.test' } })
    expect(titles()).toEqual(['zebra news'])
    fireEvent.change(search, { target: { value: 'nothing like this' } })
    expect(screen.queryAllByRole('listitem')).toHaveLength(0)
    expect(screen.getByText('No feeds match your search.')).toBeInTheDocument()
  })

  it('unsubscribeReportsThatRowsFeed', () => {
    const { onUnsubscribe, onClose } = renderDialog()
    fireEvent.click(within(row('Apple Blog')).getByRole('button', { name: 'Unsubscribe from Apple Blog' }))
    expect(onUnsubscribe).toHaveBeenCalledExactlyOnceWith(FEEDS[1])
    expect(onClose).not.toHaveBeenCalled()
  })

  it('closeButtonCloses', () => {
    const { onClose } = renderDialog()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledOnce()
  })
})
