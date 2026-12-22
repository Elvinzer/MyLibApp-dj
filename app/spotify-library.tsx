"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "../lib/api-fetch";

type Song = { id: string; title: string; artist: string };
type Account = { account: string; name: string };
type Playlist = { id: string; name: string };
type LocalTrack = {
  id: string;
  url: string;
  spotifyIds?: string[];
  status: string;
  mediaReady: boolean;
};
type Filter = "all" | "missing" | "present";
type Source = { tracks: Song[]; skipped: number };
const extensions = ".wav,.aif,.aiff,.flac,.mp3,.m4a,.aac,.ogg,.opus";
const keyFor = (account: string) => "mylib-spotify-basket:" + account;

function restoreBasket(account: string): Song[] {
  try {
    const saved = JSON.parse(localStorage.getItem(keyFor(account)) || "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const result = await apiFetch("/api" + path, options);
  const data = await result.json();
  if (!result.ok)
    throw new Error(
      typeof data.detail === "string" ? data.detail : "La demande a échoué.",
    );
  return data;
}

const messages: Record<string, string> = {
  access:
    "Spotify a refusé l’accès. Vérifiez les autorisations et les utilisateurs de votre application Spotify.",
  denied: "L’autorisation Spotify a été refusée.",
  error: "La connexion Spotify a échoué ou expiré. Réessayez depuis MyLib.",
};

export default function SpotifyLibrary({
  visible,
  localTracks,
  refresh,
}: {
  visible: boolean;
  localTracks: LocalTrack[];
  refresh: () => Promise<void>;
}) {
  const [session, setSession] = useState<Account | null>();
  const [clientId, setClientId] = useState("");
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [sourceId, setSourceId] = useState("liked");
  const [source, setSource] = useState<Source | null>(null);
  const [basket, setBasket] = useState<Song[]>([]);
  const [basketOpen, setBasketOpen] = useState(false);
  const [files, setFiles] = useState<Record<string, File>>({});
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [playlistError, setPlaylistError] = useState("");
  const [sourceError, setSourceError] = useState("");
  const [loadingPlaylists, setLoadingPlaylists] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState("");
  const basketHeading = useRef<HTMLHeadingElement>(null);
  const basketButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!visible || session !== undefined) return;
    const controller = new AbortController();
    const url = new URL(window.location.href);
    const outcome = url.searchParams.get("spotify");
    if (outcome) {
      url.searchParams.delete("spotify");
      history.replaceState(history.state, "", url);
      if (messages[outcome]) setError(messages[outcome]);
    }
    void request<Account | null>("/spotify/library/session", {
      signal: controller.signal,
    })
      .then((account) => {
        if (controller.signal.aborted) return;
        setBasket(account ? restoreBasket(account.account) : []);
        setSession(account);
      })
      .catch((cause: Error) => {
        if (!controller.signal.aborted) {
          setSession(null);
          setError(cause.message);
        }
      });
    return () => controller.abort();
  }, [visible, session]);

  useEffect(() => {
    if (!session) return;
    try {
      localStorage.setItem(keyFor(session.account), JSON.stringify(basket));
    } catch {}
  }, [basket, session]);

  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    setLoadingPlaylists(true);
    setPlaylistError("");
    void request<Playlist[]>("/spotify/library/playlists", {
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted) return;
        setPlaylists(result);
        setSourceId((id) =>
          id === "liked" || result.some((item) => item.id === id)
            ? id
            : "liked",
        );
      })
      .catch((cause: Error) => {
        if (!controller.signal.aborted) setPlaylistError(cause.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingPlaylists(false);
      });
    return () => controller.abort();
  }, [session, revision]);

  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    setSource(null);
    setSourceError("");
    void request<Source>("/spotify/library/sources/" + sourceId, {
      signal: controller.signal,
    })
      .then((result) => {
        if (!controller.signal.aborted) setSource(result);
      })
      .catch((cause: Error) => {
        if (!controller.signal.aborted) setSourceError(cause.message);
      });
    return () => controller.abort();
  }, [session, sourceId, revision]);

  const linked = useMemo(() => {
    const found = new Map<string, LocalTrack>();
    for (const track of localTracks) {
      const match =
        /^https:\/\/open\.spotify\.com\/track\/([a-z0-9]{22})$/i.exec(
          track.url,
        );
      if (match) found.set(match[1], track);
      for (const id of track.spotifyIds ?? []) found.set(id, track);
    }
    return found;
  }, [localTracks]);
  const selectedIds = useMemo(
    () => new Set(basket.map((song) => song.id)),
    [basket],
  );
  const search = query.trim().toLocaleLowerCase("fr");
  const rows = (source?.tracks ?? []).filter(
    (song) =>
      (filter === "all" || linked.has(song.id) === (filter === "present")) &&
      (song.title + " " + song.artist).toLocaleLowerCase("fr").includes(search),
  );
  const selectable = rows.filter(
    (song) => !linked.has(song.id) && !selectedIds.has(song.id),
  );
  const pendingFiles = basket.filter(
    (song) => files[song.id] && !linked.has(song.id),
  );

  async function connect() {
    setError("");
    setAuthBusy(true);
    try {
      if (location.hostname !== "127.0.0.1")
        throw new Error(
          "Ouvrez MyLib à l’adresse 127.0.0.1 indiquée par son lanceur.",
        );
      const result = await request<{ url: string }>(
        "/spotify/library/connect",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ client_id: clientId.trim() }),
        },
      );
      window.location.assign(result.url);
    } catch (cause) {
      setError((cause as Error).message);
      setAuthBusy(false);
    }
  }

  async function disconnect() {
    setAuthBusy(true);
    setError("");
    try {
      await request("/spotify/library/session", { method: "DELETE" });
      if (session) {
        try {
          localStorage.removeItem(keyFor(session.account));
        } catch {}
      }
      setSession(null);
      setBasket([]);
      setFiles({});
      setFailures({});
      setPlaylists([]);
      setSource(null);
      setSourceId("liked");
      setBasketOpen(false);
      setNotice("");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setAuthBusy(false);
    }
  }

  function addSongs(songs: Song[]) {
    setBasket((current) =>
      Array.from(
        new Map([...current, ...songs].map((song) => [song.id, song])).values(),
      ),
    );
  }

  function removeSong(id: string) {
    setBasket((current) => current.filter((song) => song.id !== id));
    setFiles(({ [id]: _file, ...rest }) => rest);
    setFailures(({ [id]: _failure, ...rest }) => rest);
  }

  async function importFiles(songs: Song[]) {
    if (running || !songs.length) return;
    setRunning(true);
    setNotice("");
    const failed: Record<string, string> = {};
    let accepted = 0;
    for (const [index, song] of songs.entries()) {
      setNotice(`Envoi ${index + 1} sur ${songs.length} · ${song.title}`);
      const file = files[song.id];
      const params = new URLSearchParams({
        name: file.name,
        spotify_id: song.id,
      });
      try {
        await request("/import/file?" + params, {
          method: "POST",
          headers: { "content-type": "application/octet-stream" },
          body: file,
        });
        accepted++;
        removeSong(song.id);
      } catch (cause) {
        failed[song.id] = (cause as Error).message;
      }
    }
    await refresh();
    setFailures((current) => ({ ...current, ...failed }));
    setNotice(
      `${accepted} fichier(s) pris en charge · ${Object.keys(failed).length} envoi(s) à réessayer`,
    );
    setRunning(false);
  }

  const sourceName =
    playlists.find((playlist) => playlist.id === sourceId)?.name ??
    "Titres likés";
  const present =
    source?.tracks.filter((song) => linked.has(song.id)).length ?? 0;
  return (
    <section
      hidden={!visible}
      className="discovery-workspace spotify-library"
      aria-labelledby="spotify-title"
    >
      <h1 id="spotify-title" tabIndex={-1}>
        Spotify
      </h1>
      {error && (
        <p role="alert" className="alert error">
          {error}
        </p>
      )}
      {session === undefined && visible && (
        <p role="status">Vérification de la connexion Spotify…</p>
      )}
      {session === null && (
        <form
          className="spotify-setup"
          onSubmit={(event) => {
            event.preventDefault();
            void connect();
          }}
        >
          <p>
            Connectez votre compte pour ouvrir vos playlists et vos titres
            likés.
          </p>
          <details>
            <summary>Configurer l’accès Spotify</summary>
            <p>
              Créez une application dans le{" "}
              <a
                href="https://developer.spotify.com/dashboard"
                target="_blank"
                rel="noreferrer"
              >
                Spotify Dashboard
              </a>{" "}
              avec l’accès Web API. Enregistrez{" "}
              <code>http://127.0.0.1:3000/spotify-callback</code> comme URI de
              redirection.
            </p>
            <p>
              Copiez le Client ID de cette application. Pour un autre compte,
              autorisez-le dans le Dashboard.
            </p>
          </details>
          <label htmlFor="spotify-client-id">Client ID Spotify</label>
          <input
            id="spotify-client-id"
            value={clientId}
            onChange={(event) => setClientId(event.target.value)}
            required
            pattern="[a-fA-F0-9]{32}"
            autoComplete="off"
          />
          <button type="submit" className="primary" disabled={authBusy}>
            Connecter la bibliothèque Spotify
          </button>
        </form>
      )}
      {session && (
        <>
          <div className="spotify-actions">
            <span>Connecté · {session.name}</span>
            <button
              type="button"
              className="secondary"
              onClick={() => setRevision((value) => value + 1)}
            >
              Actualiser
            </button>
            <button
              type="button"
              className="secondary"
              disabled={running || authBusy}
              onClick={() => void disconnect()}
            >
              Déconnecter la bibliothèque Spotify
            </button>
          </div>
          <div className="spotify-actions">
            <label htmlFor="spotify-source">Bibliothèque Spotify</label>
            <select
              id="spotify-source"
              value={sourceId}
              onChange={(event) => {
                setSource(null);
                setSourceId(event.target.value);
                setQuery("");
                setFilter("all");
              }}
            >
              <option value="liked">Titres likés</option>
              {playlists.map((playlist) => (
                <option key={playlist.id} value={playlist.id}>
                  {playlist.name}
                </option>
              ))}
            </select>
            <button
              ref={basketButton}
              type="button"
              className="primary"
              aria-expanded={basketOpen}
              aria-controls="spotify-basket"
              onClick={() => {
                if (basketOpen) setBasketOpen(false);
                else {
                  setBasketOpen(true);
                  requestAnimationFrame(() => basketHeading.current?.focus());
                }
              }}
            >
              Panier ({basket.length})
            </button>
          </div>
          {loadingPlaylists && <p role="status">Chargement des playlists…</p>}
          {playlistError && (
            <p role="alert" className="alert error">
              {playlistError}
            </p>
          )}
          <div
            id="spotify-basket"
            hidden={!basketOpen}
            className="spotify-basket"
          >
            <div className="spotify-actions">
              <h2 tabIndex={-1} ref={basketHeading}>
                Panier Spotify
              </h2>
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setBasketOpen(false);
                  basketButton.current?.focus();
                }}
              >
                Fermer le panier
              </button>
              <button
                type="button"
                className="secondary"
                disabled={running || !basket.length}
                onClick={() => {
                  setBasket([]);
                  setFiles({});
                  setFailures({});
                }}
              >
                Vider le panier
              </button>
              <button
                type="button"
                className="primary"
                disabled={running || !pendingFiles.length}
                onClick={() => void importFiles(pendingFiles)}
              >
                Importer les fichiers ({pendingFiles.length})
              </button>
            </div>
            {basket.length ? (
              <p>
                Choisissez sur votre Mac le fichier audio autorisé correspondant
                à chaque titre.
              </p>
            ) : (
              <p>
                Ajoutez des titres depuis vos playlists ou vos titres likés.
              </p>
            )}
            <ul className="spotify-song-list">
              {basket.map((song) => (
                <li key={song.id}>
                  <strong>
                    {song.title} <small>{song.artist}</small>
                  </strong>
                  {linked.has(song.id) ? (
                    <span>Associé dans MyLib</span>
                  ) : (
                    <>
                      <label className="spotify-file">
                        <span className="sr-only">
                          Fichier audio pour {song.title} · {song.artist}
                        </span>
                        <input
                          type="file"
                          accept={extensions}
                          disabled={running}
                          onChange={(event) => {
                            const file = event.target.files?.[0];
                            if (file)
                              setFiles((current) => ({
                                ...current,
                                [song.id]: file,
                              }));
                          }}
                        />
                      </label>
                      <button
                        className="secondary"
                        type="button"
                        disabled={running || !files[song.id]}
                        onClick={() => void importFiles([song])}
                      >
                        {failures[song.id] ? "Réessayer" : "Importer"}
                      </button>
                    </>
                  )}
                  <button
                    className="secondary"
                    type="button"
                    disabled={running}
                    onClick={() => removeSong(song.id)}
                    aria-label={`Retirer ${song.title} du panier`}
                  >
                    Retirer
                  </button>
                  {failures[song.id] && (
                    <span role="alert">{failures[song.id]}</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
          {notice && <p role="status">{notice}</p>}
          <h2>{sourceName}</h2>
          {sourceError && (
            <p role="alert" className="alert error">
              {sourceError}
            </p>
          )}
          {!source && !sourceError && (
            <p role="status">Chargement des morceaux…</p>
          )}
          {source && (
            <>
              <p>
                {source.tracks.length} titre(s) · {present} dans MyLib ·{" "}
                {source.tracks.length - present} manquant(s)
              </p>
              {source.skipped > 0 && (
                <p>
                  {source.skipped} élément(s) indisponible(s) ou non pris en
                  charge.
                </p>
              )}
              <div className="spotify-actions">
                <label htmlFor="spotify-search">
                  Rechercher un titre ou un artiste
                </label>
                <input
                  id="spotify-search"
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
                <label htmlFor="spotify-filter">Afficher</label>
                <select
                  id="spotify-filter"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value as Filter)}
                >
                  <option value="all">Tous les titres</option>
                  <option value="missing">Titres manquants</option>
                  <option value="present">Déjà dans MyLib</option>
                </select>
                <button
                  className="secondary"
                  type="button"
                  disabled={running || !selectable.length}
                  onClick={() => addSongs(selectable)}
                >
                  Sélectionner les manquants affichés ({selectable.length})
                </button>
              </div>
              {!rows.length && (
                <p>
                  {source.tracks.length
                    ? "Aucun morceau ne correspond aux filtres."
                    : "Aucun morceau dans cette liste."}
                </p>
              )}
              <ul className="spotify-song-list">
                {rows.map((song) => {
                  const local = linked.get(song.id);
                  return (
                    <li key={song.id}>
                      <label className="spotify-song">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(song.id)}
                          disabled={running || !!local}
                          onChange={(event) =>
                            event.target.checked
                              ? addSongs([song])
                              : removeSong(song.id)
                          }
                        />
                        <span>
                          <strong>{song.title}</strong>
                          <small>{song.artist}</small>
                        </span>
                      </label>
                      {local && (
                        <a href={"#track/" + local.id}>
                          {local.mediaReady
                            ? "Déjà présent"
                            : ["error", "interrupted"].includes(local.status)
                              ? "Traitement à reprendre"
                              : "Traitement en cours"}
                        </a>
                      )}
                      <a
                        href={"https://open.spotify.com/track/" + song.id}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`Écouter ${song.title} sur Spotify`}
                      >
                        Spotify
                      </a>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </>
      )}
    </section>
  );
}
