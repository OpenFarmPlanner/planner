La vue graphique montre vos surfaces de culture sous forme de plan à l’échelle, telles qu’elles se présentent sur le terrain. Vous la trouvez sous **Planification des cultures → Graphique**.

> La vue graphique porte la mention **Bêta** et est encore en développement. Elle est facultative : vous pouvez planifier toutes vos cultures dans les tableaux. Les deux utilisent les mêmes données ; aucune position n’est ajoutée automatiquement.

## Choisir le site et le mode

1. Si vous avez plusieurs sites, choisissez le site dans la barre d’outils au-dessus du graphique. Un site unique est sélectionné automatiquement.
2. Choisissez le mode :
   - **Planification** : placer des plantes dans les planches et positionner les séries.
   - **Modifier les surfaces** : ajouter, déplacer et faire pivoter parcelles et planches et modifier leurs dimensions.

Le bouton calendrier définit la **Date de référence des cultures**. Si aujourd’hui est dans la saison choisie, le graphique s’ouvre sur **Aujourd’hui**, sinon sur **Toute la saison**. Votre choix est conservé.

## Sélectionner

- Cliquez sur une planche, une parcelle ou une plantation pour voir ses détails et ses tâches dans le panneau latéral. Sur téléphone, ils s’affichent dans un panneau en bas de l’écran.
- Cliquez ou touchez le nom d’une parcelle ou d’une planche pour sélectionner cette surface même lorsqu’elle est entièrement couverte par des planches ou des plantations, ou lorsque le nom de la parcelle se trouve à l’extérieur avec un trait de rappel. Un lien dans le panneau latéral (ou le panneau inférieur ou la barre d’outils sur petit écran) permet aussi de sélectionner la surface parente depuis une plantation ou une planche sélectionnée.
- Cochez les tâches directement dans le panneau latéral. Les tâches terminées passent dessous dans un groupe repliable (replié par défaut lors d’une nouvelle sélection) et peuvent être rouvertes en décochant la case ; les tâches terminées peuvent aussi être rouvertes sur les pages de détail des surfaces de culture.
- `Maj`, `Ctrl` ou `⌘` + clic ajoute un objet à la sélection ou l’en retire.
- Tracez un rectangle de sélection depuis un espace vide et, dans **Modifier les surfaces**, aussi depuis l’intérieur d’une parcelle non sélectionnée ; avec `Maj`, il complète la sélection.
- Sur écran tactile, appuyez longuement sur un objet, choisissez **Sélection multiple** et touchez d’autres objets. **Sélectionner avec un cadre** se trouve dans les outils du plan.

## Déplacer la vue et zoomer

- **Déplacer** : faites glisser avec le bouton central de la souris, en maintenant `Espace` ou avec l’outil main (`H`). Cela fonctionne aussi au-dessus des objets et pendant une modification. Sur écran tactile, glissez avec un doigt.
- **Touches fléchées** : lorsque le focus est dans le graphique, elles déplacent une sélection déplaçable, sinon la vue. `Ctrl` + flèche (`⌘` + flèche sur Mac) déplace toujours la vue.
- **Zoomer** : avec la molette, en pinçant ou avec les boutons de zoom. **Ajuster à la vue complète** affiche tout le site.
- Zoomez pour voir les rangs et les points de plantation prévus.

## Ajouter des plants

**Ajouter des plants** travaille dans la surface sélectionnée :

- **Une à une** place une plante par clic, par exemple un arbre fruitier. Chaque plante est enregistrée dès qu’elle est placée, comme décrit plus bas pour les rangs et les zones (**Annuler** ou **Terminé**, sans **Enregistrer**) ; toutes les plantes d’une surface de culture rejoignent le même plan. Si plusieurs plans existants correspondent à la culture et à la date, le panneau latéral demande une seule fois, après la première plante, si elle en rejoint un ou crée un nouveau plan ; d’ici là, la plante reste non enregistrée, et la réponse vaut pour cette surface de culture pendant la session. Si l’enregistrement échoue, la plante reste visible comme non enregistrée, avec **Réessayer** et **Abandonner**. **Annuler** retire exactement la dernière plante placée, et pour la première d’un nouveau plan aussi le plan ; **Rétablir** la restaure. Les plantes individuelles ne peuvent être enregistrées que si le site a une longueur et une largeur ; sinon, le Graphique ne place aucune plante et le signale dans le panneau latéral.
- **Rang** et **Zone** demandent deux points : faites glisser, ou cliquez ou touchez deux fois. Sans sélection, ils dessinent dans la surface de culture où vous commencez, que la vue graphique met en évidence et affiche comme cible. Chaque rang ou zone est enregistré dès que vous relâchez : le premier crée le plan de culture, chaque suivant dans la même surface de culture le rejoint. Commencer dans une autre surface de culture crée un plan distinct avec la même culture, la même date et les mêmes réglages ; revenir dans une surface poursuit son plan. En haut du panneau latéral figurent le titre (« Ajouter des plants », puis la culture dès le premier rang) et, à l’autre extrémité, le bouton qui met fin au tracé : **Annuler** tant que rien n’a été tracé pendant cette session, ensuite **Terminé** ; deux appuis sur `Échap` y mettent fin aussi (le premier abandonne un rang ou une zone commencé). Les dispositions enregistrées sont conservées dans les deux cas. Un bref **Enregistré** à côté du résumé (« 3 rangs · 501 plants ») confirme l’enregistrement. S’il échoue, une boîte d’erreur qui nomme la disposition non enregistrée le remplace, avec **Réessayer** et **Abandonner**. Sans culture, seule l’indication « Choisissez d’abord une culture. » s’affiche. **Annuler** retire exactement le dernier rang ou la dernière zone tracé, et pour le premier aussi le plan créé ; **Rétablir** le restaure.
- Pour continuer plus tard à tracer dans un plan enregistré, sélectionnez sa disposition et choisissez **Tracer un autre rang** ou **Tracer une autre zone**. Si le plan ne peut pas être modifié (accès en lecture seule, travaux enregistrés, nombre maximal de dispositions), l’action en indique la raison.
- **Remplir toute la surface** plante toute la surface.

Des légumes tracés en zone dans une planche deviennent une disposition de plantation. Pour les plantes individuelles, le point indique la position du tronc et le cercle translucide le diamètre de la plante.

Sélectionnez une disposition de plantation enregistrée pour la modifier directement : faites-la glisser pour la déplacer, tirez ses poignées pour la redimensionner ou saisissez des valeurs exactes dans le panneau latéral. La vue graphique enregistre au relâchement, avec `Entrée` ou quand vous quittez les champs ; `Échap` annule les valeurs saisies et `Ctrl` + `Z` (`⌘` + `Z` sur Mac) annule une modification enregistrée. **Valeurs de plantation** reste visible en haut du panneau latéral et montre l’évolution de la surface, des rangs, de la longueur totale des rangs et du nombre de plants (actuel → nouveau) ; la vue graphique ne demande confirmation que si des travaux ont déjà été enregistrés. Dans **Plus d'actions** pour la disposition sélectionnée, **Convertir en plants individuels** convertit au besoin un tracé en rangs.

Une série que la vue graphique dispose automatiquement (**Disposition automatique**) se sélectionne et se modifie de la même façon. La sélectionner, zoomer, changer de date ou recharger la page n’enregistre rien. La première modification terminée (déplacement, redimensionnement, valeur saisie, rangs ou direction) fixe sa position dans la même série, et la mention disparaît. `Ctrl` + `Z` (`⌘` + `Z` sur Mac) rétablit la disposition automatique.

Dans une disposition en rangs, la dernière valeur saisie reste fixe et l’autre s’adapte. Si vous saisissez le **Nombre de rangs**, exactement autant de rangs sont répartis régulièrement sur le rectangle inchangé et l’**Espacement entre les rangs** est calculé (légèrement arrondi vers le bas ; une marge saisie est conservée). Si vous saisissez l’**Espacement entre les rangs**, il est conservé exactement et le nombre de rangs découle de la taille. Le champ calculé porte le repère « auto ». Lorsque vous redimensionnez la disposition, aussi au clavier ou dans **Position et dimensions**, la valeur fixe est conservée : avec un espacement fixe, des rangs s’ajoutent ou disparaissent ; avec un nombre de rangs fixe, les rangs s’écartent ou se rapprochent. Videz le nombre de rangs pour revenir au nombre automatique. Si l’espacement calculé est plus serré que recommandé, un avis s’affiche, mais la saisie n’est pas bloquée.

## Déplacer des plants enregistrés

Faites glisser une plante enregistrée pour corriger sa position ; sur écran tactile, touchez-la d’abord. Si elle se trouve ensuite dans une autre surface de culture, la série est divisée ou la plante rejoint une série correspondante. La récolte affectée est répartie selon le nombre de plants.

## Modifier les surfaces

En mode **Modifier les surfaces**, vous ajoutez des parcelles et des planches, les déplacez ou modifiez leurs dimensions. Déplacez une parcelle par son bord, par son nom ou, une fois sélectionnée, depuis l’intérieur — y compris en faisant glisser depuis l’une de ses planches (pour déplacer une seule planche dans une parcelle sélectionnée, cliquez d’abord sur la planche puis faites-la glisser). `Suppr` vérifie si la sélection peut être supprimée.

- Lors de la création d’une parcelle ou d’une planche, saisissez la longueur et la largeur ou tracez directement un rectangle dans l’espace libre de la surface parente (sur écran tactile, touchez deux coins). Le brouillon reste dans l’espace libre, met à jour les dimensions en direct dans le même formulaire, peut être déplacé ou redimensionné par ses poignées et n’est créé qu’avec **Enregistrer** ; `Échap` annule.
- Si vous modifiez la longueur d’une parcelle, les planches de même longueur suivent déjà pendant le glissement. Dans une parcelle raccourcie, les planches qui dépasseraient se décalent vers l’intérieur et ne sont raccourcies que si elles ne tiennent plus. `Échap` interrompt le glissement ; `Ctrl` + `Z` (`⌘` + `Z` sur Mac) rétablit ensemble la parcelle, les planches et les séries. Modifier la largeur ne change pas les planches. Après la saisie et l’enregistrement d’une longueur ou d’une largeur, le raccourci fonctionne aussi tant que le curseur est encore dans le champ ; tant qu’elle n’est pas enregistrée, il annule seulement le texte saisi.
- Si un site n’a pas encore de parcelles, la carte au-dessus du graphique propose **Ajouter une parcelle** et **Aller aux surfaces de culture**. Vous pouvez aussi planifier directement sur le site sans parcelles.
- Le bleu clair montre l’espace libre hors des parcelles, le vert clair l’espace libre dans les parcelles hors des planches.
- Les parcelles sans dimensions complètes apparaissent comme un espace réservé hachuré au bord pointillé avec une étiquette à côté du nom (sans erreur dans les avertissements de disposition). Une fois sélectionnées, **Saisir les dimensions** dans le panneau latéral ouvre directement l’éditeur de dimensions.
- Un avertissement de disposition signale des passages trop étroits, un problème de disposition des chevauchements ou des surfaces hors limites.
- Si une culture commencée ou des tâches effectuées bloquent le changement de dimensions dans la saison sélectionnée, la fenêtre en précise la raison, indique l’étape suivante (une saison ultérieure compatible, la création de la saison suivante ou la saisie d’une fin de récolte ou d’une date de fin de culture manquante) et propose directement **Corriger les mesures** avec les valeurs saisies.

## Enregistrer une perte dans le graphique

Pour un plant individuel ou une disposition sélectionnée, **Enregistrer une perte** est accessible directement dans le panneau latéral ainsi que dans le menu contextuel et le menu à trois points. La perte est enregistrée sur la série correspondante pour la saison active sans supprimer de repère ni modifier les quantités planifiées ; pour des plants individuels sélectionnés, vous pouvez reprendre explicitement leur nombre comme quantité perdue.

## Si l’enregistrement échoue

Si l’enregistrement d’une modification dans la vue graphique échoue (tracé, déplacement, redimensionnement, suppression, dimensions, espacements des allées ou statut d’une tâche), la première phrase nomme ce qui est concerné et la seconde ligne indique la cause et la marche à suivre : absence de connexion, délai dépassé, erreur du serveur, mise à jour en cours, session expirée, autorisation manquante ou élément supprimé. **Réessayer** n’est proposé que lorsqu’une nouvelle tentative peut réussir ; en cas d’autorisation manquante ou d’élément supprimé, la boîte d’erreur de tracé propose uniquement **Abandonner**. Après un délai dépassé, le message n’affirme pas que rien n’a été enregistré, et réessayer le premier tracé ne crée jamais de seconde série.
