Si votre ferme planifiait jusqu’ici dans des tableurs, vous n’avez pas à tout ressaisir à la main. À travers l’exemple de la **Ferme maraîchère Bachwiese**, ce chapitre explique quoi rassembler d’abord, dans quel ordre importer et comment les trois imports se distinguent. Le détail pas à pas figure sous [Import et export](manual:import-and-export).

## Ce qu’il faut rassembler avant de migrer

Avant son premier import, Hanna réunit trois éléments issus des tableurs existants de la Ferme maraîchère Bachwiese :

- **Liste des surfaces :** sites, parcelles et planches avec largeur, longueur et type d’abri (plein champ, tunnel, serre).
- **Liste des cultures :** cultures et variétés avec espacements, durée de culture, durée de pépinière et rendements attendus.
- **Saisons passées :** anciens plans de culture (au moins des une à trois dernières années) pour activer immédiatement les contrôles de rotation et la comparaison entre saisons.

## Le bon ordre d’importation

Importez toujours vos données dans cet ordre :

1. **Les surfaces de culture d’abord :** les planches et parcelles doivent exister avant que les séries y fassent référence. Voir [Surfaces de culture](manual:growing-areas).
2. **Les cultures ensuite :** importez les cultures courantes depuis la [Bibliothèque de cultures](manual:crops#bibliotheque-de-cultures) ou importez votre propre tableur via **Mes cultures → Import/Export**.
3. **Les plans de culture en dernier — de la saison la plus ancienne à la plus récente :** commencez par la saison la plus ancienne (pour la Ferme maraîchère Bachwiese : 2024, puis 2025, puis la saison en cours), ou chargez un seul fichier muni d’une colonne saison. Le contrôle de rotation voit ainsi immédiatement les précédents culturaux lors de la planification.

## Comment les trois imports se distinguent

Les trois domaines proposent des modèles à télécharger et un aperçu avant enregistrement, mais ils traitent volontairement les conflits, les doublons et l’annulation différemment :

- **Surfaces de culture ([Exporter et importer des surfaces de culture](manual:import-and-export#exporter-et-importer-des-surfaces-de-culture)) :** prend en charge ODS, XLSX, CSV et JSON ; sites, parcelles et planches peuvent figurer dans n’importe quel ordre, et les conditions de site vides restent héritées. L’aperçu indique le projet cible, la saison effective, les nouvelles surfaces, les lignes inchangées ignorées ainsi que les conflits ou erreurs. Les surfaces existantes divergentes sont signalées en conflit et jamais écrasées. Un import confirmé peut être annulé en une étape dans l’**Historique des versions**.
- **Cultures ([Importer des cultures](manual:import-and-export#importer-des-cultures)) :** prend en charge ODS, XLSX, CSV (`.csv` ou `.zip`) et JSON. L’aperçu montre comment chaque valeur est interprétée ; vous confirmez avec **Lancer l’import**. Les lignes en double portant le même nom et la même variété sont ignorées (seule la première ligne compte). Contrairement aux surfaces et aux plans de culture, l’import de cultures ne dispose pas d’une annulation globale en un clic ; vous modifiez ou supprimez ensuite chaque culture ou consultez l’[Historique des versions](manual:projects-and-seasons#historique-des-versions).
- **Plans de culture ([Exporter et importer des plans de culture](manual:import-and-export#exporter-et-importer-des-plans-de-culture)) :** prend en charge ODS, XLSX, CSV et JSON avec des en-têtes reconnus dans toutes les langues prises en charge. Sans colonne saison, toutes les lignes vont dans la saison active ; avec une colonne saison, elles sont regroupées par saison et les saisons manquantes ne sont créées qu’après confirmation explicite. Les cultures et planches inconnues ou ambiguës se résolvent directement dans l’aperçu par valeur source (associer ou ignorer) ; une erreur ne bloque que la ligne concernée. Les lignes passées (saisons écoulées ou dates réelles uniquement) sont importées comme historique, **sans tâches ouvertes** ni **besoin en semences ou en plants**. Les doublons (même saison, culture, planche et date de semis/plantation) sont ignorés. Un import confirmé peut être annulé en une étape dans l’**Historique des versions**, saisons nouvellement créées comprises.

## Pièges courants

- **Noms incohérents :** harmonisez à l’avance les graphies comme « Carotte » et « Carottes » ou « Planche 1 » et « P1 » — ou associez-les proprement dans l’aperçu d’import des plans de culture.
- **Largeurs de planches manquantes :** sans largeur renseignée, la colonne **Mètres de planche** reste vide ; incluez les largeurs dès l’import des surfaces.
- **Saison en cours importée avant l’historique :** importez aussi les années précédentes, sinon le contrôle [Rotation des cultures et planches adaptées](manual:planting-plans#rotation-des-cultures-et-planches-adaptees) ne voit pas les familles récentes.
- **Années passées saisies comme plan actif :** importez les années terminées dans leur saison passée ou avec leurs dates réelles afin d’éviter d’anciennes tâches ouvertes ou des besoins d’achat superflus.
- **Ignorer l’aperçu :** vérifiez toujours brièvement conflits, lignes ignorées et nouvelles saisons dans l’aperçu avant de confirmer.
