from urllib.parse import parse_qs, urlparse

import pytest
from fastapi.testclient import TestClient

from backend import main, spotify_library as web, store

TRACK = 'A' * 22
PLAYLIST = 'B' * 22
FOLLOWED = 'C' * 22


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(store, 'ROOT', tmp_path)
    monkeypatch.setattr(web, 'pending', None)
    monkeypatch.setenv('MYLIB_ORIGIN', 'http://127.0.0.1:3000')
    monkeypatch.setattr(main.POOL, 'submit', lambda *args: None)
    store.init()
    with TestClient(main.app, headers={'x-mylib-token': main.TOKEN}) as test_client:
        yield test_client


def test_callback_binds_state_and_keeps_tokens_private(client, monkeypatch):
    monkeypatch.setattr(web, 'token_request', lambda **data: {
        'access_token': 'private', 'refresh_token': 'private-refresh',
        'expires_in': 3600, 'scope': web.SCOPES,
    })
    monkeypatch.setattr(web, 'api_get', lambda *args: {
        'id': 'owner', 'account_id': 'stable-account', 'display_name': 'Profil',
    })
    start = client.post('/spotify/library/connect', json={'client_id': 'a' * 32})
    params = parse_qs(urlparse(start.json()['url']).query)
    assert params['redirect_uri'] == ['http://127.0.0.1:3000/spotify-callback']
    assert params['code_challenge_method'] == ['S256']
    state = params['state'][0]
    endpoint = '/spotify/library/callback'
    assert client.post(endpoint, json={'state': 'wrong', 'code': 'code'}).status_code == 400
    assert client.post(endpoint, json={'state': state, 'code': 'code'}).is_success
    assert client.post(endpoint, json={'state': state, 'code': 'code'}).status_code == 400
    assert web.session_path().stat().st_mode & 0o777 == 0o600
    assert client.get('/spotify/library/session').json() == {
        'account': 'stable-account', 'name': 'Profil',
    }
    assert client.delete('/spotify/library/session').is_success
    assert not web.session_path().exists()


def test_only_owned_playlists_and_supported_tracks_are_returned(client, monkeypatch):
    monkeypatch.setattr(web, 'active_session', lambda: {'owner': 'owner'})
    track = {'type': 'track', 'id': TRACK, 'name': 'Morceau', 'artists': [{'name': 'DJ'}]}
    calls = []

    def api_get(session, path, **params):
        calls.append((path, params.get('offset')))
        if path == '/me/playlists':
            if params['offset'] == 0:
                return {'items': [{'id': FOLLOWED, 'name': 'Suivie', 'owner': {'id': 'other'}}],
                        'next': 'next-page'}
            return {'items': [{'id': PLAYLIST, 'name': 'À moi', 'owner': {'id': 'owner'}}]}
        if path == '/playlists/' + FOLLOWED:
            return {'owner': {'id': 'other'}}
        if path == '/playlists/' + PLAYLIST:
            return {'owner': {'id': 'owner'}}
        if path == '/me/tracks':
            return {'items': [{'track': track}]}
        assert path == '/playlists/' + PLAYLIST + '/items'
        return {'items': [{'item': track}, {'item': track}, {'item': None},
                          {'item': {'type': 'episode', 'id': FOLLOWED}}]}

    monkeypatch.setattr(web, 'api_get', api_get)
    assert client.get('/spotify/library/playlists').json() == [{'id': PLAYLIST, 'name': 'À moi'}]
    assert ('/me/playlists', 1) in calls
    assert client.get('/spotify/library/sources/' + FOLLOWED).status_code == 404
    expected = [{'id': TRACK, 'title': 'Morceau', 'artist': 'DJ'}]
    assert client.get('/spotify/library/sources/' + PLAYLIST).json() == {'tracks': expected, 'skipped': 2}
    assert client.get('/spotify/library/sources/liked').json()['tracks'] == expected


def test_file_association_reuses_local_content_and_prevents_duplicate(client):
    endpoint = '/import/file?name=test.wav'
    first = client.post(endpoint, content=b'wav fixture').json()
    linked = client.post(endpoint + '&spotify_id=' + TRACK, content=b'wav fixture').json()
    repeated = client.post(endpoint + '&spotify_id=' + TRACK, content=b'another file').json()
    assert not first['duplicate']
    assert linked['duplicate'] and repeated['duplicate']
    assert linked['track']['id'] == repeated['track']['id'] == first['track']['id']
    tracks = client.get('/library').json()['tracks']
    assert len(tracks) == 1 and tracks[0]['spotifyIds'] == [TRACK]
    with store.db() as conn:
        conn.execute('DELETE FROM tracks WHERE id=?', (tracks[0]['id'],))
        assert not conn.execute('SELECT * FROM spotify_files').fetchall()
