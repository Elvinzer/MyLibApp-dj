"""Read the connected account's collection through the official Spotify Web API."""
import base64
import hashlib
import json
import os
import re
import secrets
import tempfile
import threading
import time
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from . import store

router = APIRouter(prefix='/spotify/library')
ACCOUNT_URL = 'https://accounts.spotify.com'
API_URL = 'https://api.spotify.com/v1'
SCOPES = 'playlist-read-private user-library-read'
CALLBACK = '/spotify-callback'
TRACK_ID = re.compile(r'[A-Za-z0-9]{22}')
LOCK = threading.Lock()
pending = None


class Connect(BaseModel):
    client_id: str = Field(pattern=r'^[a-fA-F0-9]{32}$')


class Callback(BaseModel):
    state: str = Field(max_length=128)
    code: str = Field(default='', max_length=2048)


def session_path():
    return store.ROOT / 'spotify-web-session.json'


def read_session():
    try:
        return json.loads(session_path().read_text())
    except FileNotFoundError:
        return None


def save_session(session):
    with tempfile.NamedTemporaryFile(mode='w', dir=store.ROOT, delete=False) as file:
        temporary = store.ROOT / file.name
        try:
            json.dump(session, file)
            file.flush()
            temporary.replace(session_path())
        finally:
            temporary.unlink(missing_ok=True)


def spotify_request(method, url, **kwargs):
    try:
        with httpx.Client(timeout=12, trust_env=False) as client:
            response = client.request(method, url, **kwargs)
    except httpx.RequestError:
        raise HTTPException(503, 'Spotify est momentanément inaccessible.') from None
    if response.status_code == 429:
        retry = response.headers.get('Retry-After', '')
        wait = f' dans {retry} s' if retry.isdecimal() and len(retry) <= 6 else ' plus tard'
        raise HTTPException(429, f'Spotify limite les requêtes. Réessayez{wait}.')
    if response.status_code == 403:
        raise HTTPException(403, 'Spotify refuse cet accès. Vérifiez les autorisations et les utilisateurs de votre application Spotify.')
    if response.status_code in (400, 401):
        raise HTTPException(401, 'Autorisation Spotify invalide ou expirée. Reconnectez Spotify.')
    if response.status_code == 404:
        raise HTTPException(404, 'Ce contenu n’est plus disponible sur Spotify.')
    if not response.is_success:
        raise HTTPException(502, 'Spotify n’a pas pu traiter la demande.')
    try:
        return response.json()
    except ValueError:
        raise HTTPException(502, 'Spotify a renvoyé une réponse illisible.') from None


def token_request(**data):
    return spotify_request('POST', ACCOUNT_URL + '/api/token', data=data)


def api_get(session, path, **params):
    return spotify_request('GET', API_URL + path, params=params,
                           headers={'Authorization': 'Bearer ' + session['access_token']})


def renewed(session, tokens):
    return {**session, 'access_token': tokens['access_token'],
            'refresh_token': tokens.get('refresh_token') or session.get('refresh_token'),
            'expires': time.time() + tokens['expires_in']}


def active_session():
    with LOCK:
        session = read_session()
        if not session:
            raise HTTPException(401, 'Connectez Spotify pour afficher votre bibliothèque.')
        if session['expires'] <= time.time() + 30:
            session = renewed(session, token_request(
                grant_type='refresh_token', client_id=session['client_id'],
                refresh_token=session['refresh_token']))
            save_session(session)
        return session


@router.get('/session')
def status():
    with LOCK:
        session = read_session()
        return {'account': session['account'], 'name': session['name']} if session else None


@router.post('/connect')
def connect(body: Connect):
    global pending
    origin = os.environ.get('MYLIB_ORIGIN', '')
    if not re.fullmatch(r'http://127\.0\.0\.1:[0-9]{1,5}', origin):
        raise HTTPException(503, 'Ouvrez MyLib via son lanceur sur 127.0.0.1.')
    verifier = secrets.token_urlsafe(64)
    state = secrets.token_urlsafe(32)
    redirect = origin + CALLBACK
    digest = hashlib.sha256(verifier.encode()).digest()
    challenge = base64.urlsafe_b64encode(digest).decode().rstrip('=')
    with LOCK:
        pending = (state, verifier, body.client_id, redirect, time.monotonic() + 600)
    return {'url': ACCOUNT_URL + '/authorize?' + urlencode({
        'client_id': body.client_id, 'response_type': 'code', 'scope': SCOPES,
        'redirect_uri': redirect, 'state': state, 'code_challenge_method': 'S256',
        'code_challenge': challenge,
    })}


@router.post('/callback')
def callback(body: Callback):
    global pending
    with LOCK:
        if not pending or pending[-1] < time.monotonic() or not secrets.compare_digest(
            pending[0].encode(), body.state.encode()
        ):
            raise HTTPException(400, 'La demande d’autorisation a expiré.')
        _, verifier, client_id, redirect, _ = pending
        pending = None
        if not body.code:
            raise HTTPException(400, 'Autorisation Spotify refusée.')
        tokens = token_request(grant_type='authorization_code', client_id=client_id,
                               redirect_uri=redirect, code_verifier=verifier, code=body.code)
        if not set(SCOPES.split()).issubset(tokens.get('scope', '').split()):
            raise HTTPException(403, 'Accordez l’accès aux playlists privées et aux titres likés.')
        session = renewed({'client_id': client_id}, tokens)
        profile = api_get(session, '/me')
        session.update(account=profile.get('account_id') or profile['id'],
                       owner=profile['id'], name=profile.get('display_name') or profile['id'])
        save_session(session)
    return {'ok': True}


@router.delete('/session')
def disconnect():
    global pending
    with LOCK:
        pending = None
        session_path().unlink(missing_ok=True)
    return {'ok': True}


def pages(session, path, **params):
    offset = 0
    while True:
        page = api_get(session, path, limit=50, offset=offset, **params)
        items = page['items']
        yield from items
        if not page.get('next') or not items:
            return
        offset += len(items)


@router.get('/playlists')
def playlists():
    session = active_session()
    return [{'id': entry['id'], 'name': entry['name']}
            for entry in pages(session, '/me/playlists')
            if entry and (entry.get('owner') or {}).get('id') == session['owner']]


@router.get('/sources/{source}')
def source_tracks(source: str):
    session = active_session()
    if source == 'liked':
        entries = pages(session, '/me/tracks')
    else:
        if not TRACK_ID.fullmatch(source):
            raise HTTPException(404, 'Playlist introuvable.')
        playlist = api_get(session, '/playlists/' + source, fields='owner(id)')
        if (playlist.get('owner') or {}).get('id') != session['owner']:
            raise HTTPException(404, 'Cette playlist n’appartient pas à votre compte.')
        entries = pages(session, '/playlists/' + source + '/items')
    tracks = {}
    skipped = 0
    for entry in entries:
        item = (entry or {}).get('item') or (entry or {}).get('track') or {}
        identifier = item.get('id') or ''
        if (item.get('type') != 'track' or (entry or {}).get('is_local')
                or item.get('is_local') or not TRACK_ID.fullmatch(identifier)):
            skipped += 1
            continue
        tracks.setdefault(identifier, {
            'id': identifier, 'title': item['name'],
            'artist': ', '.join(artist['name'] for artist in item.get('artists', [])),
        })
    return {'tracks': list(tracks.values()), 'skipped': skipped}
