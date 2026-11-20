import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  ArrowLeft, Bell, Check, ImagePlus, LogOut, MessageCircle, Plus, Search, Send, ShieldCheck, Trash2, UserPlus, UserRound, Users, X,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetMySocialProfileQueryKey, getGetConversationMessagesQueryKey, getGetGroupConversationMessagesQueryKey, getListConversationsQueryKey, getListGroupConversationsQueryKey,
  getListFriendsQueryKey, getListFriendRequestsQueryKey, getSearchSocialUsersQueryKey,
  useCreateGroupConversation, useDeleteMyAvatar, useGetConversationMessages, useGetGroupConversationMessages, useGetMySocialProfile, useListConversations, useListGroupConversations,
  useListFriendRequests, useListFriends, useRemoveFriend, useRespondToFriendRequest,
  useRequestUploadUrl, useSearchSocialUsers, useSendFriendRequest, useSendGroupConversationMessage, useSendMessage,
  useUpdateMySocialProfile, useUploadMyAvatar,
} from '@workspace/api-client-react';
import type { PublicSocialProfile } from '@workspace/api-client-react';
import { useClerk } from '@clerk/react';
import { ImageHostPanel } from './image-host';

type Props = {
  onClose: () => void;
  signedIn: boolean;
  onNavigate: (path: string) => void;
  notificationTarget?: { conversationId: string; kind: 'direct' | 'group'; revision: number };
};
type Section = 'people' | 'requests' | 'chats' | 'images' | 'profile';
type ActiveChat = { id: string; kind: 'direct' | 'group' } | null;

function Avatar({ person, large = false }: { person?: Pick<PublicSocialProfile, 'displayName' | 'avatarUrl'> | null; large?: boolean }) {
  return <span className={`person-avatar${large ? ' large' : ''}`}>{person?.avatarUrl ? <img src={person.avatarUrl} alt="" /> : <UserRound size={large ? 20 : 15} strokeWidth={1.6} />}</span>;
}

function stamp(value?: string | null) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function SocialPanel({ onClose, signedIn, onNavigate, notificationTarget }: Props) {
  const client = useQueryClient();
  const { signOut } = useClerk();
  const profile = useGetMySocialProfile({ query: { queryKey: getGetMySocialProfileQueryKey(), enabled: signedIn, retry: false } });
  const friends = useListFriends({ query: { queryKey: getListFriendsQueryKey(), enabled: signedIn, refetchOnMount: 'always' } });
  const incoming = useListFriendRequests({ direction: 'incoming' }, { query: { queryKey: getListFriendRequestsQueryKey({ direction: 'incoming' }), enabled: signedIn, refetchOnMount: 'always' } });
  const outgoing = useListFriendRequests({ direction: 'outgoing' }, { query: { queryKey: getListFriendRequestsQueryKey({ direction: 'outgoing' }), enabled: signedIn, refetchOnMount: 'always' } });
  const conversations = useListConversations({ query: { queryKey: getListConversationsQueryKey(), enabled: signedIn, refetchOnMount: 'always' } });
  const groupConversations = useListGroupConversations({ query: { queryKey: getListGroupConversationsQueryKey(), enabled: signedIn, refetchOnMount: 'always' } });
  const [section, setSection] = useState<Section>('people');
  const [query, setQuery] = useState('');
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editUsername, setEditUsername] = useState('');
  const normalizedQuery = query.trim();
  const search = useSearchSocialUsers({ q: normalizedQuery.length >= 2 ? normalizedQuery : '  ' }, {
    query: { queryKey: getSearchSocialUsersQueryKey({ q: normalizedQuery.length >= 2 ? normalizedQuery : '  ' }), enabled: signedIn && normalizedQuery.length >= 2, retry: false },
  });
  const [activeChat, setActiveChat] = useState<ActiveChat>(null);
  const activeConversation = activeChat?.kind === 'direct' ? activeChat.id : null;
  const activeGroupConversation = activeChat?.kind === 'group' ? activeChat.id : null;
  const [draft, setDraft] = useState('');
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>([]);
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission | 'unsupported'>(() => typeof window !== 'undefined' && 'Notification' in window ? window.Notification.permission : 'unsupported');
  const [notificationFeedback, setNotificationFeedback] = useState('');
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
  const createGroup = useCreateGroupConversation();
  const sendGroupMessage = useSendGroupConversationMessage();
  const messages = useGetConversationMessages(activeConversation || '', { limit: 100 }, {
    query: {
      queryKey: getGetConversationMessagesQueryKey(activeConversation || '', { limit: 100 }),
      enabled: signedIn && !!activeConversation,
      refetchInterval: activeConversation ? 4500 : false,
      refetchOnMount: 'always',
    },
  });
  const groupMessages = useGetGroupConversationMessages(activeGroupConversation || '', { limit: 100 }, {
    query: {
      queryKey: getGetGroupConversationMessagesQueryKey(activeGroupConversation || '', { limit: 100 }),
      enabled: signedIn && !!activeGroupConversation,
      refetchInterval: activeGroupConversation ? 4500 : false,
      refetchOnMount: 'always',
    },
  });

  const currentProfile = profile.data;
  const conversation = conversations.data?.find((item) => item.id === activeConversation);
  const groupConversation = groupConversations.data?.find((item) => item.id === activeGroupConversation);
  const friendIds = useMemo(() => new Set(friends.data?.map((friend) => friend.id) || []), [friends.data]);
  const outgoingIds = useMemo(() => new Set(outgoing.data?.map((request) => request.user.id) || []), [outgoing.data]);

  useEffect(() => {
    if (!notificationTarget) return;
    setSection('chats');
    setCreatingGroup(false);
    setActiveChat({ id: notificationTarget.conversationId, kind: notificationTarget.kind });
    setMutationError('');
    setSuccessMessage('');
  }, [notificationTarget?.conversationId, notificationTarget?.kind, notificationTarget?.revision]);

  useEffect(() => {
    const syncPermission = () => {
      if (typeof window !== 'undefined' && 'Notification' in window) setNotificationPermission(window.Notification.permission);
    };
    if (typeof window !== 'undefined') window.addEventListener('focus', syncPermission);
    return () => {
      if (typeof window !== 'undefined') window.removeEventListener('focus', syncPermission);
    };
  }, []);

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
    if (!activeChat || !draft.trim()) return;
    const content = draft.trim();
    setMutationError('');
    try {
      if (activeChat.kind === 'direct') {
        await sendMessage.mutateAsync({ conversationId: activeChat.id, data: { content } });
        await client.invalidateQueries({ queryKey: getGetConversationMessagesQueryKey(activeChat.id, { limit: 100 }) });
        await client.invalidateQueries({ queryKey: getListConversationsQueryKey() });
      } else {
        await sendGroupMessage.mutateAsync({ conversationId: activeChat.id, data: { content } });
        await client.invalidateQueries({ queryKey: getGetGroupConversationMessagesQueryKey(activeChat.id, { limit: 100 }) });
        await client.invalidateQueries({ queryKey: getListGroupConversationsQueryKey() });
      }
      setDraft('');
    } catch (error) {
      setMutationError(error instanceof Error ? error.message : 'Message could not be sent.');
    }
  };
  const submitGroup = async (event: FormEvent) => {
    event.preventDefault();
    const name = groupName.trim();
    if (!name) {
      setMutationError('Add a name for this group.');
      return;
    }
    if (name.length < 2 || name.length > 80) {
      setMutationError('Group names must be 2–80 characters.');
      return;
    }
    if (!selectedMemberIds.length) {
      setMutationError('Choose at least one friend to start the group.');
      return;
    }
    setMutationError('');
    try {
      const created = await createGroup.mutateAsync({ data: { name, memberIds: selectedMemberIds } });
      await client.invalidateQueries({ queryKey: getListGroupConversationsQueryKey() });
      setGroupName('');
      setSelectedMemberIds([]);
      setCreatingGroup(false);
      setSection('chats');
      setActiveChat({ id: created.id, kind: 'group' });
      setSuccessMessage(`“${created.name}” is ready.`);
    } catch (error) {
      setMutationError(error instanceof Error ? error.message : 'The group could not be created.');
    }
  };
  const requestNotifications = async () => {
    if (!('Notification' in window)) {
      setNotificationPermission('unsupported');
      setNotificationFeedback('This browser does not support notifications.');
      return;
    }
    if (window.Notification.permission !== 'default') {
      setNotificationPermission(window.Notification.permission);
      setNotificationFeedback(window.Notification.permission === 'granted'
        ? 'Notifications are already allowed in this browser.'
        : 'Notifications are blocked. Change this site’s permission in browser settings.');
      return;
    }
    try {
      const permission = await window.Notification.requestPermission();
      setNotificationPermission(permission);
      setNotificationFeedback(permission === 'granted'
        ? 'Notifications are on for this browser.'
        : 'Permission was not granted. You can change it in browser settings.');
    } catch {
      setNotificationFeedback('The browser could not update notification permission.');
    }
  };
  const toggleMember = (id: string) => {
    setSelectedMemberIds((selected) => selected.includes(id)
      ? selected.filter((memberId) => memberId !== id)
      : selected.length < 19 ? [...selected, id] : selected);
    setMutationError('');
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
          <button className="chrome-icon" type="button" aria-label="Close panel" data-testid="button-close-social-panel" onClick={onClose}><X size={17} /></button>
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
                {(['people', 'requests', 'chats', 'images', 'profile'] as Section[]).map((item) => <button key={item} className={`social-tab${section === item ? ' active' : ''}`} type="button" data-testid={`tab-social-${item}`} onClick={() => { setSection(item); setActiveChat(null); setCreatingGroup(false); setMutationError(''); setSuccessMessage(''); }}>{item === 'people' ? 'Find people' : item === 'requests' ? `Requests${(incoming.data?.length || 0) ? ` · ${incoming.data?.length}` : ''}` : item === 'chats' ? 'Messages' : item === 'images' ? 'Images' : 'Profile'}</button>)}
              </nav>
              {mutationError && <div className="social-alert" role="alert" style={{ marginTop: 14 }}>{mutationError}</div>}
              {successMessage && <div className="auth-success" role="status" style={{ marginTop: 14 }}>{successMessage}</div>}

              {section === 'people' && <>
                <div className="social-section-title"><span>Find people</span><span>By name or username</span></div>
                <label className="social-search"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search people…" aria-label="Search people" /></label>
                {normalizedQuery.length < 2 ? <div className="social-empty"><Search size={19} />Enter at least two characters to search.</div> : search.isLoading ? <div className="social-loading"><div /><div /><div /></div> : search.isError ? <div className="social-error">People search is unavailable right now.<button type="button" onClick={() => void search.refetch()}>Try again</button></div> : (search.data || []).length === 0 ? <div className="social-empty"><Users size={19} />No people found. Try another name.</div> : (search.data || []).map((person) => (
                  <div className="person-row" key={person.id}><Avatar person={person} /><div className="social-name"><strong>{person.displayName}</strong><span>@{person.username}</span></div>
                    {friendIds.has(person.id) ? <button className="social-mini-btn muted" type="button" data-testid={`button-open-friend-chat-${person.id}`} onClick={() => { setSection('chats'); const match = conversations.data?.find((item) => item.friend.id === person.id); if (match) setActiveChat({ id: match.id, kind: 'direct' }); }}>Friends</button>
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
                <section className="notification-control" aria-label="Browser notifications">
                  <div className="notification-copy"><span className="notification-icon"><Bell size={15} /></span><div><strong>Browser notifications</strong><span data-testid="status-notification-permission">{notificationPermission === 'unsupported' ? 'Not supported by this browser' : notificationPermission === 'granted' ? 'Allowed on this device' : notificationPermission === 'denied' ? 'Blocked in browser settings' : 'Off — ask only when you choose'}</span></div></div>
                  <button className="notification-action" type="button" data-testid="button-request-notifications" disabled={notificationPermission === 'unsupported' || notificationPermission === 'granted'} onClick={() => void requestNotifications()}>{notificationPermission === 'granted' ? 'On' : notificationPermission === 'denied' ? 'Blocked' : notificationPermission === 'unsupported' ? 'Unavailable' : 'Turn on'}</button>
                  {notificationFeedback && <p className="notification-feedback" role="status" data-testid="status-notification-feedback">{notificationFeedback}</p>}
                </section>
                {activeChat ? <div className="chat-top">
                  <button className="chat-back" type="button" data-testid="button-back-conversations" onClick={() => { setActiveChat(null); setDraft(''); }} aria-label="Back to conversations"><ArrowLeft size={15} /></button>
                  {activeChat.kind === 'direct' && conversation ? <><Avatar person={conversation.friend} /><div className="social-name"><strong>{conversation.friend.displayName}</strong><span>@{conversation.friend.username}</span></div></>
                    : activeChat.kind === 'group' && groupConversation ? <><span className="group-avatar"><Users size={16} /></span><div className="social-name"><strong>{groupConversation.name}</strong><span>{groupConversation.members.length} people</span></div></>
                      : <div className="social-name"><strong>Loading conversation…</strong><span>Finding your chat</span></div>}
                </div> : <>
                  <div className="social-section-title"><span>Your conversations</span><MessageCircle size={14} /></div>
                  <div className="conversation-actions"><span>Private chats with friends</span><button type="button" className="create-group-trigger" data-testid="button-new-group" onClick={() => { setCreatingGroup((value) => !value); setMutationError(''); setSuccessMessage(''); }}><Plus size={14} /> New group</button></div>
                  {creatingGroup && <form className="group-create-form" onSubmit={(event) => void submitGroup(event)}>
                    <div className="group-form-heading"><strong>Start a group</strong><span>Choose friends to bring together.</span></div>
                    <label className="group-name-field">Group name<input data-testid="input-group-name" value={groupName} maxLength={80} onChange={(event) => setGroupName(event.target.value)} placeholder="e.g. Weekend plans" required /></label>
                    <div className="group-member-heading"><span>Friends</span><span>{selectedMemberIds.length}/19 selected</span></div>
                    {!friends.data?.length && !friends.isLoading && !friends.isError && <div className="group-no-friends">Add a friend before creating a group.</div>}
                    {friends.isLoading ? <div className="social-loading"><div /><div /></div> : friends.isError ? <div className="social-error">Your friends could not be loaded.<button type="button" onClick={() => void friends.refetch()}>Try again</button></div> : (friends.data || []).map((friend) => {
                      const checked = selectedMemberIds.includes(friend.id);
                      return <label className={`group-friend-option${checked ? ' selected' : ''}`} key={friend.id} data-testid={`row-group-friend-${friend.id}`}>
                        <input type="checkbox" checked={checked} disabled={!checked && selectedMemberIds.length >= 19} onChange={() => toggleMember(friend.id)} data-testid={`checkbox-group-friend-${friend.id}`} />
                        <Avatar person={friend} /><span className="social-name"><strong>{friend.displayName}</strong><span>@{friend.username}</span></span>
                      </label>;
                    })}
                    <div className="group-form-actions"><button className="group-cancel" type="button" data-testid="button-cancel-group" onClick={() => { setCreatingGroup(false); setMutationError(''); }}>Cancel</button><button className="group-create-submit" type="submit" data-testid="button-create-group" disabled={createGroup.isPending || !groupName.trim() || !selectedMemberIds.length}>{createGroup.isPending ? 'Creating…' : 'Create group'}</button></div>
                  </form>}
                  {conversations.isLoading || groupConversations.isLoading ? <div className="social-loading"><div /><div /><div /></div> : <>
                    {conversations.isError && <div className="social-error">Direct conversations could not be loaded.<button type="button" onClick={() => void conversations.refetch()}>Try again</button></div>}
                    {groupConversations.isError && <div className="social-error">Group conversations could not be loaded.<button type="button" onClick={() => void groupConversations.refetch()}>Try again</button></div>}
                    {!conversations.isError && !groupConversations.isError && !conversations.data?.length && !groupConversations.data?.length && !creatingGroup && <div className="social-empty" data-testid="empty-conversations"><MessageCircle size={20} />Conversations with friends will appear here. Start a direct chat from your friends or create a group.</div>}
                    {(groupConversations.data || []).map((item) => <button className="conversation-row group-conversation-row" key={`group-${item.id}`} type="button" data-testid={`button-open-group-${item.id}`} onClick={() => { setActiveChat({ id: item.id, kind: 'group' }); setDraft(''); }}>
                      <span className="group-avatar"><Users size={16} /></span><div className="social-name"><strong>{item.name}</strong><span className="conversation-preview">{item.latestMessage ? `${item.latestMessage.sender.displayName}: ${item.latestMessage.content}` : `${item.members.length} people · Start a conversation`}</span></div>{item.unreadCount > 0 && <span className="unread-count">{item.unreadCount}</span>}
                    </button>)}
                    {(conversations.data || []).map((item) => <button className="conversation-row" key={`direct-${item.id}`} type="button" data-testid={`button-open-direct-${item.id}`} onClick={() => { setActiveChat({ id: item.id, kind: 'direct' }); setDraft(''); }}><Avatar person={item.friend} /><div className="social-name"><strong>{item.friend.displayName}</strong><span className="conversation-preview">{item.latestMessage?.content || 'Start a conversation'}</span></div>{item.unreadCount > 0 && <span className="unread-count">{item.unreadCount}</span>}</button>)}
                  </>}
                </>}
                {activeChat && ((activeChat.kind === 'direct' && conversation) || (activeChat.kind === 'group' && groupConversation)) && <>
                  <div className="chat-messages" aria-live="polite" data-testid="list-chat-messages">
                    {activeChat.kind === 'direct' ? messages.isLoading ? <div className="social-loading"><div /><div /></div> : messages.isError ? <div className="social-error">Messages could not be loaded.<button type="button" onClick={() => void messages.refetch()}>Try again</button></div> : !messages.data?.length ? <div className="social-empty" data-testid="empty-chat-messages">Say hello to start this conversation.</div> : messages.data.map((message) => <div className={`chat-bubble${message.sender.id === currentProfile?.id ? ' mine' : ''}`} key={message.id} data-testid={`message-direct-${message.id}`}>{message.content}<span className="chat-time">{stamp(message.createdAt)}</span></div>)
                      : groupMessages.isLoading ? <div className="social-loading"><div /><div /></div> : groupMessages.isError ? <div className="social-error">Group messages could not be loaded.<button type="button" onClick={() => void groupMessages.refetch()}>Try again</button></div> : !groupMessages.data?.length ? <div className="social-empty" data-testid="empty-group-messages">Start the group conversation with a message.</div> : groupMessages.data.map((message) => <div className={`group-message${message.sender.id === currentProfile?.id ? ' mine' : ''}`} key={message.id} data-testid={`message-group-${message.id}`}><Avatar person={message.sender} /><div className="group-message-body"><div className="group-message-meta"><strong>{message.sender.id === currentProfile?.id ? 'You' : message.sender.displayName}</strong><span>{stamp(message.createdAt)}</span></div><p>{message.content}</p></div></div>)}
                  </div>
                  <form className="chat-compose" onSubmit={(event) => void submitMessage(event)}><textarea value={draft} maxLength={3000} onChange={(event) => setDraft(event.target.value)} placeholder={activeChat.kind === 'group' ? `Message ${groupConversation?.name || 'group'}…` : 'Write a message…'} aria-label="Write a message" data-testid="input-chat-message" /><button type="submit" aria-label="Send message" data-testid="button-send-message" disabled={!draft.trim() || sendMessage.isPending || sendGroupMessage.isPending}><Send size={15} /></button></form>
                  <div className="avatar-note" data-testid="text-message-character-count">{draft.length}/3000 characters · Messages are private to this conversation.</div>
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
