<div align="center">

<img src="packages/openvulcan/icons/vulcan.png" alt="OpenVulcan" width="104" />

# OpenVulcan for DeepSeek Harness

**Changez de modèle et de compte et choisissez vos outils dans DeepSeek Harness**

Comptes multiples · Outils multimodaux · Compression du contexte · Variables d’environnement · Thèmes Vulcan

[![npm](https://img.shields.io/npm/v/%40openvulcan%2Fdsh-openvulcan)](https://www.npmjs.com/package/@openvulcan/dsh-openvulcan)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Issues](https://img.shields.io/github/issues/OpenVulcan/dsh-openvulcan)](https://github.com/OpenVulcan/dsh-openvulcan/issues)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/OpenVulcan/dsh-openvulcan/pulls)

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Español](README.es.md) | **Français** | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português](README.pt-BR.md)

</div>

---

## À propos

OpenVulcan est une extension libre pour les versions de bureau et web de DeepSeek Harness (DSH). Dans un même espace de travail, vous pouvez programmer avec un compte et transcrire vos réunions avec un autre. Connectez-vous auprès de votre fournisseur ou saisissez une clé API. Aucun compte OpenVulcan n’est requis. Les modèles accessibles, les quotas et les tarifs dépendent du fournisseur.

## Installation et mise à jour

Utilisez **DSH 0.4.0-rc.1 ou une version ultérieure**.

Dans la liste des plugins de DSH, choisissez **Ajouter un plugin** et collez le nom du paquet ci-dessous. Vérifiez l’éditeur et la version avant de confirmer l’installation.

~~~text
@openvulcan/dsh-openvulcan
~~~

### Ligne de commande

Les versions de bureau et web ont des profils distincts. Choisissez la commande de votre client et réutilisez-la pour les mises à jour.

#### Desktop

Quittez l’application, exécutez la commande avec l’outil en ligne de commande DSH fourni avec la version de bureau, puis relancez l’application.

~~~sh
dsh plugin --profile desktop add "@openvulcan/dsh-openvulcan@latest"
~~~

#### Web

Arrêtez le serveur web DSH, installez l’extension puis redémarrez le serveur.

~~~sh
dsh plugin --profile web add "@openvulcan/dsh-openvulcan@latest"
dsh web
~~~

## Connecter un premier modèle

1. Dans les paramètres, ouvrez **Bibliothèque de modèles → Ajouter un fournisseur**. Si le fournisseur est déjà configuré, choisissez **Ajouter un accès** pour un autre service ou **Ajouter un compte** pour le même service.
2. Connectez-vous ou saisissez une clé API. Activez un modèle, puis choisissez le modèle et le compte dans le menu de la zone de saisie du chat.
3. Dans la liste des extensions, ouvrez les composants d’OpenVulcan. Laissez le composant principal actif. La gestion des modèles, les variables d’environnement et le thème Vulcan peuvent être activés séparément.

## Fonctionnalités

### ⚙️ Fournisseurs et comptes

Gérez séparément les forfaits ChatGPT, l’API OpenAI et les abonnements Codex. Dans le chat, passez d’un compte compatible à l’autre et consultez le quota restant si le fournisseur le communique. Masquer un service conserve les choix de modèles de chaque compte.

### 🎙️ Outils multimodaux et recherche

Consultez **Modèles multimodaux → Modèles compatibles**. Pour transcrire un enregistrement, autorisez le modèle dans les paramètres du service, puis activez la transcription dans la liste des modèles configurés. Les réglages de recherche et d’extraction web de DSH permettent de choisir Tavily.

### 🧠 Compression du contexte

Définissez un seuil par modèle ou cliquez sur l’anneau d’utilisation pour le modifier dans une conversation. Parmi les préréglages de 200K, 256K, 272K, 373K, 500K et 1M, seuls ceux qui respectent la fenêtre du modèle apparaissent. Une fois le seuil atteint, l’historique est compressé au moment opportun sans modifier la limite de contexte.

### 🔑 Portée des variables d’environnement

Les valeurs de la session priment sur celles de l’espace de travail, qui priment sur les valeurs globales. Saisissez les secrets dans la fenêtre dédiée. L’injection sous le nom d’origine concerne uniquement les commandes locales et les nouveaux terminaux d’outils lancés par DSH. L’environnement du système et de l’utilisateur reste inchangé. Réservez cet accès aux processus de confiance, car ils peuvent lire la valeur d’origine.

### 🎨 Espace de travail Vulcan

Choisissez un thème dans les paramètres généraux. La barre supérieure permet de régler la taille du texte, la largeur de lecture et la langue. Vous pouvez aussi conserver l’interface de DSH et utiliser les autres composants.

## Documentation et contributions

[Guide d’utilisation (chinois)](docs/guide.zh-CN.md) · [Compression (chinois)](docs/context-threshold.md) · [Tests de compatibilité (chinois)](docs/compatibility.md) · [Catalogue de modèles signé](https://github.com/OpenVulcan/openvulcan-models)

Les contributions au code et aux traductions sont les bienvenues. Pour signaler un problème sur [GitHub Issues](https://github.com/OpenVulcan/dsh-openvulcan/issues), précisez les versions de DSH et de l’extension, le client et les étapes de reproduction. Retirez les données personnelles et les identifiants au préalable.

## Licence

[MIT](LICENSE) · [Mentions relatives aux composants tiers](THIRD_PARTY_NOTICES.md)
