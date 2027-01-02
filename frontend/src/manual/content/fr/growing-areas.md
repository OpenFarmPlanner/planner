Les surfaces de votre ferme sont organisées en trois niveaux :

- **Site** : un lieu de votre ferme, par exemple la ferme elle-même ou un terrain loué. Un projet a au moins un site.
- **Parcelle** : une partie d’un site, par exemple un champ ou un tunnel.
- **Planche** : la plus petite surface sur laquelle poussent les cultures. Les séries sont affectées aux planches.

Vous trouvez tout sous **Surfaces de culture**. La vue liste montre la structure sous forme d’arbre, la vue [graphique](manual:graphic) sous forme de plan à l’échelle. Les deux utilisent les mêmes données.

## Créer des parcelles et des planches

1. Ouvrez **Surfaces de culture**.
2. Survolez un site ou une parcelle avec la souris et choisissez l’icône plus pour créer une parcelle ou une planche en dessous. Sur mobile, appuyez sur le site ou la parcelle et choisissez **Ajouter une parcelle** ou **Ajouter une planche** dans le menu à trois points.
3. Saisissez le nom, la longueur et la largeur directement dans le tableau.

### Plusieurs planches à la fois

Dans le menu contextuel d’une parcelle, **Ajouter plusieurs planches** crée en une fois des planches de même taille. **Dupliquer la parcelle** copie une parcelle avec ses planches.

### Autres sites

Si vous cultivez sur plusieurs lieux, ajoutez-les sous **Sites** avec adresse, coordonnées, type de sol ou description. Rattachez ensuite les parcelles au bon site.

## Modifier et retirer

- Modifiez les entrées directement dans le tableau.
- Il n'y a pas de taille maximale fixe. Une planche ne peut pas être plus grande que sa parcelle, ni une parcelle plus grande que son site ; si une taille ne convient pas, le message indique la surface de l'élément parent.
- Si une culture commencée ou des tâches effectuées bloquent une modification des dimensions dans la saison sélectionnée, la fenêtre explique la raison et l’étape suivante (choisir une saison ultérieure, créer la saison suivante ou enregistrer une fin de récolte ou une date de fin de culture manquante). Si les dimensions ont simplement été mal saisies, passez directement à **Corriger les mesures** dans la même fenêtre sans ressaisir les valeurs.
- Si vous modifiez la longueur d’une parcelle, les planches de même longueur changent avec elle. Les planches plus courtes restent telles quelles tant qu’elles tiennent encore ; sinon, elles prennent la nouvelle longueur. Le message indique le nombre de planches et les longueurs. Après un allongement, **Remettre les planches à …** n’y rétablit que les planches ; après un raccourcissement, vous pouvez tout annuler ensemble. Si des séries ne tiennent plus, la fenêtre montre d’abord les nouvelles valeurs et **Tout raccourcir ensemble** enregistre en une étape. Les planches sans longueur ni largeur et celles en travers de la parcelle restent inchangées.
- Si vous raccourcissez une planche et que ses séries n’y tiennent plus, la fenêtre indique les nouvelles valeurs. **Raccourcir la planche et les séries** enregistre le tout en une étape : chaque série garde sa part de la planche et les rangs trop longs prennent la nouvelle longueur. Vous pouvez tout annuler ensemble dans l’historique des versions. Les cultures placées dans le graphique et les cultures commencées ne sont pas raccourcies.
- L’icône **Créer une série pour cette planche** planifie directement sur une planche.
- Renommer, retirer et d’autres actions se trouvent dans le menu contextuel du clic droit.
- Lors du retrait, choisissez de conserver ou non les entrées. Les conserver garde la surface du travail enregistré et libère les affectations uniquement prévues.
- Retirez en une étape plusieurs planches ou plusieurs parcelles d'un même site : sélectionnez-les avec `Maj`, `Ctrl` ou `⌘` + clic (sur écran tactile, appui long puis **Sélection multiple**), puis choisissez **Retirer les surfaces**. Vous confirmez au plus une fois, et **Annuler la dernière action** les rétablit toutes ensemble.

## Environnement de culture et rotation

Définissez l’environnement de culture d’une parcelle : **plein champ**, **tunnel** ou **serre**. Affichez la colonne optionnelle **Environnement de culture** via **Colonnes** dans le tableau ou modifiez-le sous **Conditions du site** dans les détails de la parcelle. Les planches affichent l’environnement de culture de leur parcelle en lecture seule. Les cultures peuvent avoir leurs propres périodes pour cet environnement, voir [Cultures](manual:crops#periodes-saisonnieres).

La rotation des cultures est vérifiée par planche dès que vous affectez une planche à une série. Voir [Plan de culture](manual:planting-plans#rotation-des-cultures-et-planches-adaptees).
