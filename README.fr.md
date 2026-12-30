<div align="center">

<img src="packages/openvulcan/icons/vulcan.png" alt="OpenVulcan" width="84" />

# OpenVulcan for DeepSeek Harness

**Organisez vos projets, changez de modèle et de compte et ajoutez des outils de développement à DSH sur ordinateur et sur le Web.**

[![npm](https://img.shields.io/npm/v/dsh-openvulcan)](https://www.npmjs.com/package/dsh-openvulcan)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Issues](https://img.shields.io/github/issues/OpenVulcan/dsh-openvulcan)](https://github.com/OpenVulcan/dsh-openvulcan/issues)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/OpenVulcan/dsh-openvulcan/pulls)

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Español](README.es.md) | **Français** | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português](README.pt-BR.md)

[Installation et mise à jour](#installation-et-mise-à-jour) · [Groupes de projets et thèmes](#groupes-de-projets-et-thèmes) · [Fournisseurs et comptes](#fournisseurs-et-comptes) · [Statistiques d’utilisation](#statistiques-dutilisation) · [VulcanSkills](#vulcanskills) · [Ligne de commande](#ligne-de-commande)

</div>

![Thème sombre de Vulcan avec groupes de projets et recherche toujours visible](docs/screenshots/workspace.png)

*Captures de la version de développement d’OpenVulcan dans DSH avec des données de démonstration. Les fonctions du paquet publié sur npm peuvent différer.*

## Installation et mise à jour

Utilisez **DSH 0.4.0-rc.1 ou une version ultérieure**.

Nous avons examiné les changements de DSH `0.4.0-rc.2` et `0.4.1-alpha.1`. OpenVulcan 0.1.48 utilise les nouvelles API pour autoriser les comptes DeepSeek supplémentaires et enregistrer les médias générés. Le [suivi de compatibilité](docs/compatibility.md) (en chinois) explique comment nous choisissons les tests en fonction des changements de DSH.

Dans la liste des plugins de DSH, choisissez **Ajouter un plugin** et collez le nom du paquet ci-dessous. Vérifiez l’éditeur et la version avant de confirmer l’installation.

~~~text
dsh-openvulcan
~~~

Installez un seul paquet. Si vous utilisez déjà `@openvulcan/dsh-openvulcan`, mettez-le à jour directement pour conserver vos réglages.

OpenVulcan est une extension libre. Utilisez vos comptes existants sans avoir à créer de compte OpenVulcan. Chaque fournisseur fixe les modèles accessibles, les quotas et les tarifs.

### Connecter un premier modèle

1. Dans les paramètres, ouvrez **Bibliothèque de modèles → Ajouter un fournisseur**. Si le fournisseur est déjà configuré, choisissez **Ajouter un accès** pour un autre service ou **Ajouter un compte** pour le même service.
2. Connectez-vous ou saisissez une clé API. Activez un modèle, puis choisissez le modèle et le compte dans le menu de la zone de saisie du chat.

Dans la liste des extensions, ouvrez les paramètres d’OpenVulcan et laissez le composant principal actif. La gestion des modèles, les groupes de projets, les statistiques d’utilisation, la gestion des archives, les notifications, VulcanSkills, les variables d’environnement et le thème Vulcan s’activent séparément.

Dans **Paramètres → Notifications**, choisissez de recevoir une alerte à la fin ou en cas d’échec d’une réponse en arrière-plan. Cliquez sur l’alerte pour revenir à la discussion. Par défaut, les notifications sont désactivées sur chaque appareil et les titres restent masqués.

## Groupes de projets et thèmes

Dans les paramètres, choisissez **Groupes de projets → Par groupe**. Sélectionnez plusieurs espaces de travail pour créer un groupe ou faites glisser les projets dans la barre latérale. Vous pouvez épingler un projet ou un groupe entier. Le retour à la disposition DSH conserve vos groupes et leur ordre. Les fichiers restent en place.

Avec Vulcan, le champ de recherche de projets et de sessions reste visible sous le bouton de nouvelle session. Les boutons voisins permettent de changer de vue et d’ajouter un espace de travail. Choisissez un thème dans les paramètres généraux. La barre supérieure permet de régler la taille du texte, la largeur de lecture et la langue. Vous pouvez aussi conserver l’interface de DSH et utiliser les autres composants.

L’icône au-dessus des paramètres ouvre la gestion des modèles. La barre inférieure affiche la consommation du compte, le nombre de tours et le contexte utilisé. L’icône GitHub ouvre ce dépôt. Quand une version compatible est disponible sur npm, cliquez sur l’avis en bas à droite pour consulter la mise à jour dans la page du plugin.

## Fournisseurs et comptes

La bibliothèque conserve le catalogue complet. **Seuls les modèles de conversation activés apparaissent dans DSH et dans les extensions natives qui consultent sa liste de modèles.** Sélectionnez les modèles pour un accès, puis affinez le choix par compte.

Gérez séparément les forfaits ChatGPT, l’API OpenAI et les abonnements Codex. Dans le chat, passez d’un compte compatible à l’autre et consultez le quota restant si le fournisseur le communique. Masquer un service conserve les choix de modèles de chaque compte.

Le compte API OpenAI permet aussi de générer des images et de transcrire des fichiers audio. Développez un modèle Codex ou ChatGPT pour choisir Fast ou Ultrafast si votre compte le permet. La vitesse standard est utilisée par défaut. Une vitesse supérieure peut consommer plus de crédits.

Le catalogue est en lecture seule. Les services gérés par OpenVulcan activent automatiquement les nouveaux modèles de conversation compatibles. Dans les paramètres du service, vous pouvez désactiver des modèles ou en ajouter par identifiant. Les mises à jour préservent les réglages existants et vos désactivations. Les comptes OpenDesign apparaissent après une connexion réussie.

![Accès OpenAI API et abonnement Codex avec exemples de quotas](docs/screenshots/accounts.png)

## Statistiques d’utilisation

Dans les paramètres, sélectionnez un jour sur la carte thermique annuelle pour consulter les requêtes de la journée. Regroupez les données par modèle, fournisseur ou compte, ou réunissez les comptes du même service. Les estimations tiennent compte des tarifs mis à jour chaque jour, de la taille du contexte, des plages horaires et du cache. Pour un alias, choisissez un modèle de référence ou indiquez vos propres tarifs. Les requêtes sans tarif sont exclues du coût total.

Dans les archives, filtrez les conversations par projet, restaurez-les ou vérifiez les sessions concernées avant toute suppression définitive. Les statistiques sont conservées séparément. Vous pouvez supprimer les données antérieures à une date en conservant la journée choisie.

![Évolution du nombre de jetons, carte thermique annuelle et requêtes récentes](docs/screenshots/usage.png)

## VulcanSkills

Le gestionnaire de compétences est intégré. Pour rechercher du code en local, installez [CodeKit](https://github.com/OpenVulcan/vulcanskills-codekit) dans **Paramètres → VulcanSkills → Compétences officielles**. Tapez `/codekit` dans le chat pour charger le guide, puis demandez la structure du dépôt ou l’arbre syntaxique d’un fichier.

Pour travailler sur des documents locaux, installez [Vulcan Work](https://github.com/OpenVulcan/vulcanskills-work) depuis la même liste dans DSH Desktop. Saisissez `/vulcan-work` pour remplir des formulaires PDF, vérifier des formules Excel ou modifier des fichiers Word et PowerPoint. Work et CodeKit sont facultatifs et se mettent à jour séparément.

Dépliez la compétence pour choisir le mode d’appel de chaque outil. Dans cet exemple, `repo_map` est accessible directement. L’assistant peut rechercher et appeler `ast_tree` à la demande via `vulcan_skills_call`. Les résultats longs s’affichent en aperçu et restent consultables en entier, page par page.

![CodeKit avec six outils explicites et une action implicite](docs/screenshots/vulcanskills.png)

Dans **Ajouter une compétence**, indiquez un dossier de la machine qui héberge DSH, une archive `.tgz` ou une version précise avec `npm:paquet@version`. N’installez que des compétences de confiance.

## Outils multimodaux et recherche

Choisissez des fournisseurs différents pour la création d’images, la transcription et la recherche Web tout en gardant votre modèle de conversation.

Dans les paramètres multimodaux, cochez un modèle ou définissez-le par défaut pour autoriser son utilisation par l’IA. Les nouveaux modèles sont désactivés. Vous pouvez choisir plusieurs modèles par tâche et changer de compte pour chacun. La recherche et la récupération de pages utilisent les services choisis dans DSH. Les compétences comme `openvulcan-video-gen` récupèrent automatiquement les modèles sélectionnés et le modèle par défaut pour la tâche. Utilisez `openvulcan-media-list` pour voir toute la sélection.

![Tavily sélectionné pour la recherche web de DSH](docs/screenshots/multimodal.png)

### Qwen Token Plan

Choisissez HappyWan ou Wan 3.0 pour la vidéo, Qwen Image 3.0 Pro ou Wan 2.7 pour les images et Qwen Audio pour la transcription ou la synthèse vocale.

![HappyWan comme modèle par défaut parmi les modèles vidéo du Qwen Token Plan](docs/screenshots/token-plan.png)

### Token Rhythm

Ajoutez une clé API Token Rhythm à la bibliothèque de modèles pour utiliser le même compte pour le chat et la génération d’images et de vidéos. Dans les réglages multimodaux, choisissez Qwen Image ou Wan pour les images et HappyWan ou Wan 3.0 pour les vidéos. Les modèles marqués Testing peuvent nécessiter une autorisation supplémentaire.

![Modèles de chat et outils de génération d’images et de vidéos de Token Rhythm](docs/screenshots/tokenrhythm.png)

## Compression du contexte

Si la fenêtre du modèle est de **1M**, cliquez sur l’anneau d’utilisation et choisissez **500K** pour cette conversation. À partir de 500K, DSH compresse l’historique dès que possible sans interrompre la tâche. La limite reste à 1M. Définissez une valeur par défaut par modèle. Le menu ne propose que les seuils prédéfinis ou personnalisés compatibles avec la fenêtre.

![Seuil de 500K pour une conversation avec une fenêtre de 1M](docs/screenshots/compaction.png)

## Portée des variables d’environnement

Les valeurs de la session priment sur celles de l’espace de travail, qui priment sur les valeurs globales. Saisissez les secrets dans la fenêtre dédiée. L’injection sous le nom d’origine concerne uniquement les commandes locales et les nouveaux terminaux d’outils lancés par DSH. L’environnement du système et de l’utilisateur reste inchangé. Réservez cet accès aux processus de confiance, car ils peuvent lire la valeur d’origine.

![Portée des variables, valeurs masquées et référence MCP](docs/screenshots/environment.png)

## Ligne de commande

Les versions de bureau et web ont des profils distincts. Choisissez la commande de votre client et réutilisez-la pour les mises à jour.

### Desktop

Quittez l’application, exécutez la commande avec l’outil en ligne de commande DSH fourni avec la version de bureau, puis relancez l’application.

~~~sh
dsh plugin --profile desktop add "dsh-openvulcan@latest"
~~~

### Web

Arrêtez le serveur web DSH, installez l’extension puis redémarrez le serveur.

~~~sh
dsh plugin --profile web add dsh-openvulcan
dsh web
~~~

## Documentation et contributions

[Guide d’utilisation (chinois)](docs/guide.zh-CN.md) · [VulcanSkills et CodeKit (chinois)](docs/codekit-and-skills.md) · [Compression (chinois)](docs/context-threshold.md) · [Tests de compatibilité (chinois)](docs/compatibility.md) · [Catalogue de modèles signé](https://github.com/OpenVulcan/openvulcan-models)

Les contributions au code et aux traductions sont les bienvenues. Pour signaler un problème sur [GitHub Issues](https://github.com/OpenVulcan/dsh-openvulcan/issues), précisez les versions de DSH et de l’extension, le client et les étapes de reproduction. Retirez les données personnelles et les identifiants au préalable.

## Licence

[MIT](LICENSE) · [Mentions relatives aux composants tiers](THIRD_PARTY_NOTICES.md)

Ce projet autorise [DSH Plugin](https://dsh-plugin.org/) à référencer ce dépôt et à présenter les informations de l’extension sur son site.
