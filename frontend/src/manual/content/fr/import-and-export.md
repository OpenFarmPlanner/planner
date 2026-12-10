Vos données vous appartiennent. Vous pouvez les télécharger à tout moment sous forme de tableau et importer des cultures depuis des tableaux.

## Exporter des tableaux

La plupart des pages ont un bouton **Exporter le tableau** à côté du tableau :

1. Choisissez **Exporter le tableau**.
2. Choisissez l’étendue : **Vue actuelle (filtrée)** ou **Toutes les lignes du tableau**.
3. Choisissez le format : OpenDocument (.ods), Excel (.xlsx) ou CSV.

Vous pouvez notamment exporter le plan de culture, les surfaces de culture, les sites, les cultures, les récoltes, les tâches, les fournisseurs ainsi que les besoins en semences et en plants. Les en-têtes de colonnes et les dates suivent la langue de l’application. Le nom du fichier commence par le nom du projet et se termine par la date d’export.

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
