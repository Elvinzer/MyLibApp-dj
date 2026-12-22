## Purpose

Sélectionner des morceaux depuis Spotify et importer les fichiers audio autorisés correspondants dans MyLib.

## ADDED Requirements

### Requirement: Bibliothèque Spotify personnelle
MyLib SHALL afficher les playlists appartenant au compte connecté et ses titres likés avec recherche par titre et artiste.

#### Scenario: Playlist suivie
- **WHEN** la bibliothèque contient des playlists personnelles et des playlists simplement suivies
- **THEN** seules les playlists personnelles sont affichées

### Requirement: Panier global
MyLib SHALL conserver un panier par compte avec sélection individuelle et multiple, dédupliquée par identifiant Spotify.

#### Scenario: Titre partagé
- **WHEN** le même morceau est sélectionné depuis deux listes
- **THEN** une seule entrée figure dans le panier et elle persiste après rechargement

### Requirement: Import de fichiers autorisés
MyLib SHALL signaler les titres déjà présents, accepter les fichiers associés explicitement et présenter le résultat par titre.

#### Scenario: Import partiel
- **WHEN** un fichier du lot échoue et d’autres sont reçus
- **THEN** les fichiers reçus poursuivent le traitement local et l’envoi échoué peut être repris
