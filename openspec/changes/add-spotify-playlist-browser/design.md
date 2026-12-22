## Context

Le moteur d’import individuel et le parcours d’import de fichiers sont déjà disponibles. La consultation du compte utilise la Web API Spotify.

## Goals / Non-Goals

La fonctionnalité couvre la navigation, la sélection et les fichiers fournis par l’utilisateur. La création et la synchronisation de playlists locales sont hors périmètre.

## Decisions

- Autorisation de lecture PKCE via le callback loopback de MyLib. Jetons stockés côté serveur. Les scopes couvrent les playlists privées et les titres likés.
- Filtrage par propriétaire après pagination, avec recherche locale dans la liste de morceaux chargée.
- Panier persistant par compte dans le navigateur, vidé à la déconnexion. Association Spotify → morceau local dans SQLite, avec suppression en cascade.
- Envoi des fichiers un à un via la route d’import existante, avec bilan par morceau et reprise des envois échoués.

## Risks / Trade-offs

- Application Spotify à enregistrer et comptes soumis au niveau d’accès configuré. L’interface indique comment configurer le Client ID.
- Fichiers audio à associer manuellement pour garantir le choix de version par l’utilisateur.

## Migration Plan

Créer la table d’association au démarrage sans modifier les lignes existantes.
