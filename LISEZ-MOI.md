# Paniers repas Umami (GitHub Pages + Firebase, gratuit)

Le site est hébergé gratuitement sur GitHub Pages. Firebase (offre gratuite « Spark », sans carte bancaire) garde les données et gère les connexions.

## Mise en route (environ 20 minutes)

### 1. Créer le projet Firebase
1. Va sur https://console.firebase.google.com et clique **Créer un projet** (nom au choix, Google Analytics inutile).
2. **Build > Authentication > Commencer**, onglet **Sign-in method**, active **Adresse e-mail/Mot de passe**.
3. **Build > Firestore Database > Créer une base de données**, choisis une région en Europe, démarre en **mode production**.

### 2. Coller les règles de sécurité
1. Dans Firestore, onglet **Règles**.
2. Copie tout le contenu du fichier `firestore.rules` dans l'éditeur.
3. Remplace `CHANGE-MOI` (une seule occurrence, dans le bloc `meta/setup`) par **un code secret de ton choix**. Note-le : il sert à l'installation.
4. Clique **Publier**. Ne modifie pas le fichier `firestore.rules` du dépôt : ton code ne doit apparaître que dans la console Firebase.

### 3. Relier le site à Firebase
1. **Paramètres du projet** (roue dentée) > **Vos applications** > icône **</>** (Web) > enregistre l'application.
2. Copie les valeurs de `firebaseConfig` dans le fichier `firebase-config.js`.

### 4. Mettre en ligne sur GitHub
1. Crée un dépôt **public** sur GitHub et envoie-y tous les fichiers de ce dossier (le dépôt doit être public pour utiliser GitHub Pages gratuitement ; le code et la configuration Firebase ne sont pas secrets, la sécurité vient des règles).
2. Dépôt > **Settings > Pages** > Source : **Deploy from a branch**, branche `main`, dossier `/ (root)`. L'adresse est du type `https://ton-nom.github.io/nom-du-depot/`.
3. Retourne dans Firebase : **Authentication > Settings > Domaines autorisés > Ajouter un domaine**, et ajoute `ton-nom.github.io`.

### 5. Première ouverture
Ouvre l'adresse du site. L'écran **Installation** apparaît : saisis ton code secret, ton nom, ton identifiant et ton mot de passe. Tu deviens administrateur, et cet écran ne réapparaît plus.

Ensuite, onglet **Équipe** : crée un compte par employé (identifiant + mot de passe provisoire). Chacun choisit son mot de passe à sa première connexion.

## Sécurité en place
- Les règles Firestore sont appliquées par Google, pas par le site : sans compte actif, rien ne se lit ni ne s'écrit.
- Un compte désactivé perd l'accès aux données immédiatement.
- Rôles : Équipe (saisie) et Admin (comptes + journal). Le journal enregistre le nom de la personne à chaque action.
- Déconnexion automatique après 30 minutes d'inactivité, et à la fermeture de l'onglet.
- Firebase limite lui-même les essais de connexion répétés.

## À savoir
- Sans serveur, un administrateur ne peut pas changer directement le mot de passe d'un employé. Le bouton **Mot de passe** de l'onglet Équipe crée un nouveau compte pour le même identifiant, avec le mot de passe provisoire donné, et désactive l'ancien. L'employé le change à sa prochaine connexion.
- Limites gratuites Firebase : 50 000 lectures et 20 000 écritures par jour. C'est largement suffisant pour ce site.
- Il n'y a pas de sauvegarde automatique sur l'offre gratuite de Firebase.
