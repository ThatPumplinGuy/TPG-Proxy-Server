import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  ArrowLeft, Check, ImagePlus, LogOut, MessageCircle, Search, Send, ShieldCheck, Trash2, UserPlus, UserRound, Users, X,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetMySocialProfileQueryKey, getGetConversationMessagesQueryKey, getListConversationsQueryKey,
  getListFriendsQueryKey, getListFriendRequestsQueryKey, getSearchSocialUsersQueryKey,
  useDeleteMyAvatar, useGetConversationMessages, useGetMySocialProfile, useListConversations,
  useListFriendRequests, useListFriends, useRemoveFriend, useRespondToFriendRequest,
  useRequestUploadUrl, useSearchSocialUsers, useSendFriendRequest, useSendMessage,
  useUpdateMySocialProfile, useUploadMyAvatar,
} from '@workspace/api-client-react';
import type { PublicSocialProfile } from '@workspace/api-client-react';
import { useClerk } from '@clerk/react';
import { ImageHostPanel } from './image-host';

type Props = {
  onClose: () => void;
  signedIn: boolean;
  onNavigate: (path: string) => void;
};
type Section = 'people' | 'requests' | 'chats' | 'images' | 'profile';

function Avatar({ person, large = false }: { person?: Pick<PublicSocialProfile, 'displayName' | 'avatarUrl'> | null; large?: boolean }) {
  return <span className={`person-avatar${large ? ' large' : ''}`}>{person?.avatarUrl ? <img src={person.avatarUrl} alt="" /> : <UserRound size={large ? 20 : 15} strokeWidth={1.6} />}</span>;
}

function stamp(value?: string | null) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function SocialPanel({ onClose, signedIn, onNavigate }: Props) {
  const client = useQueryClient();
  const { signOut } = useClerk();
  const profile = useGetMySocialProfile({ query: { queryKey: getGetMySocialProfileQueryKey(), enabled: signedIn, retry: false } });
  const friends = useListFriends({ query: { queryKey: getListFriendsQueryKey(), enabled: signedIn, refetchOnMount: 'always' } });
  const incoming = useListFriendRequests({ direction: 'incoming' }, { query: { queryKey: getListFriendRequestsQueryKey({ direction: 'incoming' }), enabled: signedIn, refetchOnMount: 'always' } });
  const outgoing = useListFriendRequests({ direction: 'outgoing' }, { query: { queryKey: getListFriendRequestsQueryKey({ direction: 'outgoing' }), enabled: signedIn, refetchOnMount: 'always' } });
  const conversations = useListConversations({ query: { queryKey: getListConversationsQueryKey(), enabled: signedIn, refetchOnMount: 'always', refetchInterval: 12000 } });
  const [section, setSection] = useState<Section>('people');
  const [query, setQuery] = useState('');
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editUsername, setEditUsername] = useState('');
  const normalizedQuery = query.trim();
  const search = useSearchSocialUsers({ q: normalizedQuery.length >= 2 ? normalizedQuery : '  ' }, {
    query: { queryKey: getSearchSocialUsersQueryKey({ q: normalizedQuery.length >= 2 ? normalizedQuery : '  ' }), enabled: signedIn && normalizedQuery.length >= 2, retry: false },
  });
  const [activeConversation, setActiveConversation] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [mutationError, setMutationError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const sendRequest = useSendFriendRequest();
  const respondRequest = useRespondToFriendRequest();
  const removeFriend = useRemoveFriend();
  const uploadAvatar = useUploadMyAvatar();
  const requestAvatarUpload = useRequestUploadUrl();
  const updateProfile = useUpdateMySocialProfile();
  const deleteAvatar = useDeleteMyAvatar();
  const sendMessage = useSendMessage();
  const messages = useGetConversationMessages(activeConversation || '', { limit: 100 }, {
    query: {
      queryKey: getGetConversationMessagesQueryKey(activeConversation || '', { limit: 100 }),
      enabled: signedIn && !!activeConversation,
      refetchInterval: activeConversation ? 4500 : false,
      refetchOnMount: 'always',
    },
  });

  const currentProfile = profile.data;
  const conversation = conversations.data?.find((item) => item.id === activeConversation);
  const friendIds = useMemo(() => new Set(friends.data?.map((friend) => friend.id) || []), [friends.data]);
  const outgoingIds = useMemo(() => new Set(outgoing.data?.map((request) => request.user.id) || []), [outgoing.data]);

  useEffect(() => {
    if (!currentProfile) return;
    setEditDisplayName(currentProfile.displayName);
    setEditUsername(currentProfile.username);
  }, [currentProfile?.displayName, currentProfile?.username]);

  const refreshSocial = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ['/api/social'] }),
      client.invalidateQueries({ queryKey: getListFriendRequestsQueryKey({ direction: 'incoming' }) }),
      client.invalidateQueries({ queryKey: getListFriendRequestsQueryKey({ direction: 'outgoing' }) }),
    ]);
  };
  const run = async (action: () => Promise<unknown>, done?: string) => {
    setMutationError('');
    setSuccessMessage('');
    try {
      await action();
      await refreshSocial();
      if (done) setSuccessMessage(done);
    } catch (error) {
      setMutationError(error instanceof Error ? error.message : 'That action could not be completed. Please try again.');
    }
  };
  const uploadFile = async (file?: File) => {
    if (!file) return;
    setMutationError('');
    setSuccessMessage('');
    const accepted = ['image/png', 'image/jpeg', 'image/webp'];
    if (!accepted.includes(file.type)) {
      setMutationError('Choose a PNG, JPEG, or WebP image.');
      return;
    }
    if (file.size > 500_000) {
      setMutationError('That image is too large. Choose an image under 500 KB.');
      return;
    }
    try {
      const contentType = file.type as 'image/png' | 'image/jpeg' | 'image/webp';
      const requestedUpload = await requestAvatarUpload.mutateAsync({
        data: { name: file.name, size: file.size, contentType },
      });
      const uploadResponse = await fetch(requestedUpload.uploadURL, {
        method: 'PUT',
        headers: { 'Content-Type': contentType },
        body: file,
      });
      if (!uploadResponse.ok) {
        throw new Error('The photo could not be uploaded to storage.');
      }
      await uploadAvatar.mutateAsync({
        data: { contentType, objectPath: requestedUpload.objectPath },
      });
      await client.invalidateQueries({ queryKey: getGetMySocialProfileQueryKey() });
      setSuccessMessage('Profile photo updated.');
    } catch (error) {
      setMutationError(error instanceof Error ? error.message : 'The photo could not be uploaded.');
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };
  const submitMessage = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeConversation || !draft.trim()) return;
    const content = draft.trim();
    setMutationError('');
    try {
      await sendMessage.mutateAsync({ conversationId: activeConversation, data: { content } });
      setDraft('');
      await client.invalidateQueries({ queryKey: getGetConversationMessagesQueryKey(activeConversation, { limit: 100 }) });
      await client.invalidateQueries({ queryKey: getListConversationsQueryKey() });
    } catch (error) {
      setMutationError(error instanceof Error ? error.message : 'Message could not be sent.');
    }
  };
  const submitProfile = async (event: FormEvent) => {
    event.preventDefault();
    await run(async () => {
      await updateProfile.mutateAsync({
        data: {
          displayName: editDisplayName.trim(),
          username: editUsername.trim().toLowerCase(),
        },
      });
      await client.invalidateQueries({ queryKey: getGetMySocialProfileQueryKey() });
    }, 'Profile updated.');
  };

  return (
    <aside className="social-panel" aria-label="Social and account panel">
      <button className="social-scrim" type="button" aria-label="Close social panel" onClick={onClose} />
      <div className="social-content">
        <header className="social-head">
          <div><div className="social-kicker">TPG / PEOPLE</div><h2>Social space</h2></div>
          <button className="chrome-icon" type="button" aria-label="Close panel" onClick={onClose}><X size={17} /></button>
        </header>
        <div className="social-body">
          {!signedIn ? (
            <div className="profile-card">
              <div className="profile-card-main"><span className="person-avatar large"><Users size={20} /></span><div className="social-name"><strong>Your people, alongside your browser.</strong><span>Sign in to connect privately.</span></div></div>
              <p className="avatar-note">Your proxy stays public. An account is only needed for friends and private messages.</p>
              <button className="auth-submit" type="button" onClick={() => onNavigate('/sign-in')}>Sign in</button>
              <p className="auth-switch">New here? <button type="button" onClick={() => onNavigate('/sign-up')}>Create an account</button></p>
            </div>
          ) : profile.isLoading ? <div className="social-loading"><div /><div /><div /></div> : profile.isError ? (
            <div className="social-error">Your social profile could not be loaded. Your account session may have expired.<button type="button" onClick={() => void profile.refetch()}>Try again</button></div>
          ) : (
            <>
              <div className="social-user">
                <Avatar person={currentProfile} />
                <div className="social-name"><strong>{currentProfile?.displayName || 'Your profile'}</strong><span>@{currentProfile?.username}</span></div>
                <button className="social-logout" type="button" onClick={() => void signOut({ redirectUrl: window.location.origin + import.meta.env.BASE_URL })} title="Sign out" aria-label="Sign out"><LogOut size={13} /></button>
              </div>
              <nav className="social-tabs" aria-label="Social sections">
                {(['people', 'requests', 'chats', 'images', 'profile'] as Section[]).map((item) => <button key={item} className={`social-tab${section === item ? ' active' : ''}`} type="button" onClick={() => { setSection(item); setActiveConversation(null); setMutationError(''); setSuccessMessage(''); }}>{item === 'people' ? 'Find people' : item === 'requests' ? `Requests${(incoming.data?.length || 0) ? ` · ${incoming.data?.length}` : ''}` : item === 'chats' ? 'Messages' : item === 'images' ? 'Images' : 'Profile'}</button>)}
              </nav>
              {mutationError && <div className="social-alert" role="alert" style={{ marginTop: 14 }}>{mutationError}</div>}
              {successMessage && <div className="auth-success" role="status" style={{ marginTop: 14 }}>{successMessage}</div>}

              {section === 'people' && <>
                <div className="social-section-title"><span>Find people</span><span>By name or username</span></div>
                <label className="social-search"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search people…" aria-label="Search people" /></label>
                {normalizedQuery.length < 2 ? <div className="social-empty"><Search size={19} />Enter at least two characters to search.</div> : search.isLoading ? <div className="social-loading"><div /><div /><div /></div> : search.isError ? <div className="social-error">People search is unavailable right now.<button type="button" onClick={() => void search.refetch()}>Try again</button></div> : (search.data || []).length === 0 ? <div className="social-empty"><Users size={19} />No people found. Try another name.</div> : (search.data || []).map((person) => (
                  <div className="person-row" key={person.id}><Avatar person={person} /><div className="social-name"><strong>{person.displayName}</strong><span>@{person.username}</span></div>
                    {friendIds.has(person.id) ? <button className="social-mini-btn muted" type="button" onClick={() => { setSection('chats'); const match = conversations.data?.find((item) => item.friend.id === person.id); if (match) setActiveConversation(match.id); }}>Friends</button>
                      : outgoingIds.has(person.id) ? <span className="social-mini-btn muted">Sent</span>
                        : <button className="social-mini-btn" type="button" disabled={sendRequest.isPending} onClick={() => void run(() => sendRequest.mutateAsync({ data: { userId: person.id } }), `Request sent to ${person.displayName}.`)}><UserPlus size={13} /> Add</button>}
                  </div>
                ))}
              </>}

              {section === 'requests' && <>
                <div className="social-section-title"><span>Incoming</span><span>{incoming.data?.length || 0} pending</span></div>
                {incoming.isLoading ? <div className="social-loading"><div /><div /></div> : incoming.isError ? <div className="social-error">Requests could not be loaded.<button type="button" onClick={() => void incoming.refetch()}>Try again</button></div> : !incoming.data?.length ? <div className="social-empty"><ShieldCheck size={20} />No new requests. You are all caught up.</div> : incoming.data.map((request) => <div className="request-row" key={request.id}><Avatar person={request.user} /><div className="social-name"><strong>{request.user.displayName}</strong><span>@{request.user.username}</span></div><button className="social-mini-btn" type="button" disabled={respondRequest.isPending} aria-label={`Accept ${request.user.displayName}`} onClick={() => void run(() => respondRequest.mutateAsync({ requestId: request.id, data: { action: 'accept' } }), 'Friend request accepted.')}><Check size={14} /></button><button className="social-mini-btn muted" type="button" disabled={respondRequest.isPending} aria-label={`Decline ${request.user.displayName}`} onClick={() => void run(() => respondRequest.mutateAsync({ requestId: request.id, data: { action: 'decline' } }))}><X size={14} /></button></div>)}
                <div className="social-section-title"><span>Outgoing</span><span>{outgoing.data?.length || 0}</span></div>
                {outgoing.isLoading ? <div className="social-loading"><div /><div /></div> : outgoing.isError ? <div className="social-error">Outgoing requests could not be loaded.<button type="button" onClick={() => void outgoing.refetch()}>Try again</button></div> : !outgoing.data?.length ? <div className="social-empty">No pending outgoing requests.</div> : outgoing.data.map((request) => <div className="request-row" key={request.id}><Avatar person={request.user} /><div className="social-name"><strong>{request.user.displayName}</strong><span>@{request.user.username}</span></div><span className="social-mini-btn muted">Pending</span></div>)}
              </>}

              {section === 'chats' && <>
                {activeConversation && conversation ? <div className="chat-top"><button className="chat-back" type="button" onClick={() => setActiveConversation(null)} aria-label="Back to conversations"><ArrowLeft size={15} /></button><Avatar person={conversation.friend} /><div className="social-name"><strong>{conversation.friend.displayName}</strong><span>@{conversation.friend.username}</span></div></div> : <div className="social-section-title"><span>Your conversations</span><MessageCircle size={14} /> </div>}
                {!activeConversation && (conversations.isLoading ? <div className="social-loading"><div /><div /><div /></div> : conversations.isError ? <div className="social-error">Conversations could not be loaded.<button type="button" onClick={() => void conversations.refetch()}>Try again</button></div> : !conversations.data?.length ? <div className="social-empty"><MessageCircle size={20} />Conversations with friends will appear here.</div> : conversations.data.map((item) => <button className="conversation-row" key={item.id} type="button" onClick={() => setActiveConversation(item.id)}><Avatar person={item.friend} /><div className="social-name"><strong>{item.friend.displayName}</strong><span className="conversation-preview">{item.latestMessage?.content || 'Start a conversation'}</span></div>{item.unreadCount > 0 && <span className="unread-count">{item.unreadCount}</span>}</button>))}
                {activeConversation && conversation && <>
                  <div className="chat-messages" aria-live="polite">{messages.isLoading ? <div className="social-loading"><div /><div /></div> : messages.isError ? <div className="social-error">Messages could not be loaded.<button type="button" onClick={() => void messages.refetch()}>Try again</button></div> : !messages.data?.length ? <div className="social-empty">Say hello to start this conversation.</div> : messages.data.map((message) => <div className={`chat-bubble${message.sender.id === currentProfile?.id ? ' mine' : ''}`} key={message.id}>{message.content}<span className="chat-time">{stamp(message.createdAt)}</span></div>)}</div>
                  <form className="chat-compose" onSubmit={(event) => void submitMessage(event)}><textarea value={draft} maxLength={3000} onChange={(event) => setDraft(event.target.value)} placeholder="Write a message…" aria-label="Write a message" /><button type="submit" aria-label="Send message" disabled={!draft.trim() || sendMessage.isPending}><Send size={15} /></button></form>
                  <div className="avatar-note">{draft.length}/3000 characters · Messages are private to this conversation.</div>
                </>}
              </>}

              {section === 'images' && <ImageHostPanel />}

              {section === 'profile' && <>
                <div className="social-section-title"><span>Your account</span></div>
                <div className="profile-card">
                  <div className="profile-card-main"><Avatar person={currentProfile} large /><div className="social-name"><strong>{currentProfile?.displayName}</strong><span>@{currentProfile?.username}</span></div></div>
                  <div className="profile-details"><div className="profile-detail"><span>Email</span><strong>{currentProfile?.email}</strong></div><div className="profile-detail"><span>Member since</span><strong>{currentProfile?.createdAt ? new Date(currentProfile.createdAt).toLocaleDateString() : '—'}</strong></div></div>
                  <form className="profile-edit-form" onSubmit={(event) => void submitProfile(event)}>
                    <div className="auth-field"><label htmlFor="social-display-name">Display name</label><input id="social-display-name" value={editDisplayName} maxLength={100} minLength={2} onChange={(event) => setEditDisplayName(event.target.value)} required /></div>
                    <div className="auth-field"><label htmlFor="social-username">Username</label><input id="social-username" value={editUsername} maxLength={30} minLength={3} pattern="[a-z0-9][a-z0-9_-]{2,29}" onChange={(event) => setEditUsername(event.target.value.replace(/\s/g, '').toLowerCase())} required /><span className="avatar-note">Use 3–30 lowercase letters, numbers, hyphens, or underscores.</span></div>
                    <button className="auth-submit" type="submit" disabled={updateProfile.isPending}>{updateProfile.isPending ? 'Saving…' : 'Save profile'}</button>
                  </form>
                  <div className="avatar-controls"><label><ImagePlus size={14} />{uploadAvatar.isPending ? 'Uploading…' : currentProfile?.avatarUrl ? 'Change photo' : 'Add photo'}<input ref={fileRef} hidden type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => void uploadFile(event.target.files?.[0])} /></label>
                    {currentProfile?.avatarUrl && <button type="button" disabled={deleteAvatar.isPending} onClick={() => void run(async () => { await deleteAvatar.mutateAsync(); await client.invalidateQueries({ queryKey: getGetMySocialProfileQueryKey() }); }, 'Profile photo removed.')}><Trash2 size={13} /> Remove photo</button>}</div>
                  <p className="avatar-note">PNG, JPEG, or WebP · up to 500 KB. Your photo appears on your profile and in conversations.</p>
                </div>
                <button className="panel-link" style={{ marginTop: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }} type="button" onClick={() => void signOut({ redirectUrl: window.location.origin + import.meta.env.BASE_URL })}>Sign out <LogOut size={14} /></button>
              </>}
            </>
          )}
        </div>
      </div>
    </aside>
  );
}
