## Ai-je besoin de la vue graphique ?

Non. La [vue graphique](manual:graphic) est facultative et encore en bêta. Vous pouvez planifier toutes vos cultures dans les tableaux. Les deux vues utilisent les mêmes données.

## Pourquoi une série manque-t-elle dans le besoin en semences ?

Les plantations de plants achetés ne nécessitent pas de semences. Elles apparaissent dans le [besoin en plants](manual:purchasing#besoin-en-plants). Vérifiez aussi que la série appartient à la saison active et qu’elle a une culture et une surface.

## Pourquoi ne puis-je pas enregistrer une date de plantation ?

Les dates de plantation doivent se situer dans la saison de la série. Choisissez la bonne saison ou créez la suivante, voir [Projets et saisons](manual:projects-and-seasons#saisons).

## Pourquoi ne puis-je pas modifier une série ?

Une série pluriannuelle qui se poursuit depuis une saison antérieure garde ses données de planification en lecture seule dans les saisons suivantes, mais vous pouvez y ajouter et modifier des notes et des photos. Utilisez **Ouvrir la saison d’origine** dans ses détails pour modifier les données de planification. Les valeurs calculées comme la prévision de récolte sont en lecture seule.

## J’ai supprimé quelque chose par erreur

- Après une suppression, le message en bas de l’écran propose généralement **Annuler**.
- L’**historique des versions** (`Alt` + `V`) restaure des états antérieurs.
- Un projet supprimé reste 30 jours dans la **Corbeille** du sélecteur de projet.

## OpenFarmPlanner fonctionne-t-il hors ligne ?

Non. Sans connexion Internet, les modifications ne sont pas enregistrées. La barre supérieure indique quand la connexion manque.

## Pourquoi OpenFarmPlanner indique-t-il qu'il est en cours de mise à jour ?

Pendant une mise à jour, OpenFarmPlanner ne peut pas enregistrer pendant un court moment. Vos saisies restent affichées et ne sont pas enregistrées. Une fois la mise à jour terminée, enregistrez à nouveau. OpenFarmPlanner ne répète jamais une modification de lui-même. Cinq minutes avant une mise à jour, un message avec le temps restant apparaît en haut de la page ; jusque-là, vous enregistrez comme d'habitude. Ensuite, la nouvelle version s'ouvre au prochain changement de page, ou vous la chargez à tout moment avec **Recharger**. Une page contenant des saisies non enregistrées ne se recharge jamais d'elle-même.

## Comment changer la langue ?

Choisissez la langue de l’application dans les **Paramètres du compte**. Sans choix, elle suit votre navigateur. La langue du manuel se choisit avec le sélecteur de langue en haut de la page. L’anglais existe en **English (UK)** et **English (US)** avec les mêmes textes ; seules diffèrent l’écriture des dates (le 1er avril 2026 s’écrit `01/04/2026` ou `4/1/2026`) et les [unités](manual:projects-and-seasons#unites) des nouveaux projets. Sans choix, chaque appareil prend English (US) si son navigateur est réglé sur `en-US` et que son fuseau horaire se trouve aux États-Unis, sinon English (UK).

## Mes données de démo sont-elles conservées ?

La démo sans inscription est supprimée automatiquement. Pour de vraies données, inscrivez-vous et créez votre propre projet. Un projet d’exemple créé avec **Charger le projet de démonstration** reste dans votre compte jusqu’à ce que vous le supprimiez.

## Comment migrer mes tableurs vers OpenFarmPlanner ?

L’ordre le plus propre consiste à importer d’abord vos **surfaces de culture** (sites, parcelles, planches), puis vos **cultures**, et enfin vos **plans de culture** — de préférence **de la saison la plus ancienne à la plus récente**. Les contrôles de rotation et d’occupation des planches voient ainsi immédiatement les années précédentes. Plusieurs saisons tiennent dans un seul fichier, avec une colonne **Saison** ou une feuille par saison. Les lignes de saisons passées, celles qui n’ont que des dates réelles et celles dont la plantation et la récolte sont entièrement passées deviennent de l’historique, sans tâches ouvertes ni besoins en semences ; leurs dates apparaissent dans les affichages **Réelles** et **Réelles ou prévues**. Voir [Import et export](manual:import-and-export).

## Comment récupérer mes données ?

**Exporter le tableau** télécharge presque chaque tableau. Une copie complète de vos données se trouve dans les paramètres du compte, voir [Import et export](manual:import-and-export#telecharger-toutes-vos-donnees).

## Où signaler un bug ou une idée ?

Choisissez **Envoyer un retour** dans le menu en haut à droite. Le code source et les discussions se trouvent sur GitHub.
