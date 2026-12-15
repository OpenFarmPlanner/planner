Vos données vous appartiennent. Vous pouvez les télécharger à tout moment sous forme de tableau et importer des cultures depuis des tableaux.

## Exporter des tableaux

La plupart des pages ont un bouton **Exporter le tableau** à côté du tableau :

1. Choisissez **Exporter le tableau**.
2. Choisissez l’étendue : **Vue actuelle (filtrée)** ou **Toutes les lignes du tableau**.
3. Choisissez le format : OpenDocument (.ods), Excel (.xlsx) ou CSV.

Vous pouvez notamment exporter le plan de culture, les surfaces de culture, les sites, les cultures, les récoltes, les tâches, les fournisseurs ainsi que les besoins en semences et en plants. Les en-têtes de colonnes et les dates suivent la langue de l’application. Le nom du fichier commence par le nom du projet et se termine par la date d’export.

## Exporter et importer des surfaces de culture

Sur la page **Surfaces de culture**, vous pouvez exporter les sites, parcelles et planches en **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** ou **JSON**, puis les réimporter :

1. Choisissez **Importer des surfaces de culture** à côté du tableau (ou dans le menu de l’espace de travail sur mobile).
2. Si besoin, téléchargez un modèle avec exemples (**ODS**, **XLSX**, **CSV** ou **JSON**) et modifiez-le dans LibreOffice, Excel ou un éditeur de texte.
3. Choisissez le fichier. Sites, parcelles et planches peuvent apparaître dans n’importe quel ordre ; les conditions de site vides restent héritées.
4. L’aperçu indique le projet cible, la saison active, les nouvelles surfaces, les entrées inchangées ignorées ainsi que les conflits ou erreurs éventuels. Confirmez avec **Importer**.

Les surfaces existantes identiques sont ignorées ; les écarts sont signalés comme conflits sans écraser vos données. Un import terminé peut être annulé en une seule étape depuis l’**Historique du projet**.

Un nouveau projet contient un site vide portant le nom du projet. Si votre fichier apporte ses propres sites et que vous n’avez jamais utilisé ce site, l’aperçu affiche une case à cocher (cochée par défaut) : « Le site vide « … » sera remplacé par les sites du fichier. » Décochez-la pour conserver le site. Le remplacement fait partie de l’import et est annulé avec lui.

## Exporter et importer des plans de culture

Sur la page **Plans de culture**, vous pouvez exporter la vue actuelle, la saison active ou toutes les saisons au format **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** ou **JSON**, puis les réimporter :

1. Choisissez **Importer des plans de culture** à côté du tableau (ou directement depuis l’état vide).
2. Si besoin, téléchargez un modèle avec exemples (**ODS**, **XLSX**, **CSV** ou **JSON**) et modifiez-le dans LibreOffice, Excel ou un éditeur de texte. Les en-têtes sont reconnus dans toutes les langues prises en charge.
3. Choisissez le fichier. Sans colonne de saison, toutes les lignes vont dans la saison active ; avec une colonne de saison, elles sont regroupées par saison. Les saisons manquantes ne sont créées qu’après confirmation explicite.
4. Résolvez les cultures ou planches inconnues ou ambiguës directement dans l’aperçu (choisir une cible ou ignorer ces lignes) ; chaque choix s’applique à toutes les lignes ayant la même valeur source. Les erreurs ne bloquent que leur propre ligne.

Les lignes historiques (saisons passées ou dates réelles uniquement) sont importées comme historique : elles ne génèrent **aucune tâche ouverte** et **aucun besoin en semences ou plants**, et les remarques de rotation ou de capacité restent purement informatives. Les doublons (même saison, culture, planche et date de plantation) sont ignorés. Un import confirmé peut être annulé en une seule étape depuis l’**Historique du projet**, y compris les saisons créées.

## Exporter des cultures

Sous **Cultures → Import/Export**, vous exportez la culture actuelle ou toutes les cultures :

- **Excel**, **OpenDocument** ou **CSV (.zip)** pour les modifier dans un tableur.
- **JSON** pour échanger des données de culture entre projets sans perte.

## Importer des cultures

1. Ouvrez **Cultures → Import/Export** et choisissez **Importer depuis un fichier**.
2. Si besoin, téléchargez le modèle, remplacez les lignes d’exemple et complétez-le dans LibreOffice, Excel ou un autre tableur.
3. Choisissez le fichier. Les formats OpenDocument (.ods), Excel (.xlsx), CSV (.csv ou .zip) et JSON sont pris en charge.
4. L’aperçu montre comment chaque valeur a été reconnue. Lancez ensuite l’import avec **Lancer l’import**.

Les lignes en double avec le même nom et la même variété sont ignorées ; seule la première ligne compte.

## Télécharger toutes vos données

Sous **Paramètres du compte → Confidentialité et export des données**, **Télécharger mes données** télécharge une copie de vos données de compte, de projet et de bibliothèque de cultures dans un fichier JSON.

## Interface de programmation

OpenFarmPlanner dispose d’une API documentée. Créez votre propre clé d’accès pour les scripts, l’automatisation et les agents d’IA sous **Paramètres du compte → Accès à l’API**.

### Connecter des clients d’IA externes via MCP

Vous pouvez connecter des clients d’IA externes compatibles (tels que ChatGPT, Claude ou d’autres clients MCP) à un seul projet via le point de terminaison MCP distant (`/api/mcp`). La connexion utilise OAuth 2.1 avec consentement explicite pour un projet et un niveau d’autorisation (**Lecture**, **Lecture et écriture** ou **Lecture, écriture et suppression**) ; les clients compatibles peuvent aussi utiliser un jeton API de projet.

Les données du projet sélectionné sont transmises au client d’IA externe dans la limite des droits accordés. Vous pouvez mettre fin immédiatement à toute connexion MCP ou à tout jeton API sous **Paramètres du compte → Accès à l’API** avec **Révoquer**.
